"use client";

// ============================================================
// /start —— 给终端客户填写的四步向导
//
// 设计纪律（与 lib/intake.ts 的分工）：
//   1) 校验、提交体、草稿读写一律走 lib/intake.ts 的纯函数。页面里不写第二套规则，
//      否则会出现「下一步能点、提交被 400 打回来」——客户只会觉得我们坏掉了。
//   2) 每一步只渲染当前步：四步全铺在一页，客户看到 20 个字段只会关掉页面。
//   3) 按钮禁用必须给原因：灰着不解释，等于把「为什么不能继续」藏起来。
//   4) 页面上只出现「几家引擎可用」这个数字；环境变量名、模型名一律不出现。
// ============================================================
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  DRAFT_STORAGE_KEY,
  INTAKE_PROFILES,
  INTAKE_STEPS,
  MAX_BRAND,
  MAX_COMPETITORS,
  MAX_COMPETITOR_LEN,
  MAX_QUESTIONS,
  MAX_QUESTION_LEN,
  STEP_LABEL,
  buildSubmitPayload,
  canAdvance,
  effectiveProfile,
  emptyDraft,
  nextStep,
  parseDraft,
  prevStep,
  questionsOf,
  serializeDraft,
  validateStep,
  type IntakeDraft,
  type IntakeProfile,
  type IntakeStep,
} from "@/lib/intake";
import { estimateQuestionCount } from "@/lib/sampling";
import { canSubmit, pollAction } from "@/lib/ui-state";

interface IndustryItem {
  id: string;
  name: string;
  baselineTerm: string | null;
}

interface EngineState {
  ready: number;
  total: number;
}

interface ConfigState {
  freeMode: boolean;
  profile: string;
  perIpMax: number;
  globalDailyMax: number;
  reportTtlDays: number;
  privacyVersion: string;
}

interface StageState {
  status: string;
  note: string | null;
}

interface StatusData {
  status: string;
  stages: Record<string, StageState>;
  error: { code: string; message: string } | null;
  resultUrl?: string | null;
}

const PROFILE_LABEL: Record<IntakeProfile, string> = {
  quick: "快速模式",
  standard: "标准模式",
  baseline: "完整模式",
};

const STAGE_LABEL: Record<string, string> = {
  collect: "收集回答",
  stats: "统计结果",
  gate: "一致性检查",
};

const STATUS_LABEL: Record<string, string> = {
  queued: "排队中",
  pending: "等待中",
  running: "执行中",
  succeeded: "已完成",
  failed: "失败",
};

// ---------- 免费档的邮箱校验（服务端签 token，前端只负责状态机与脱敏展示） ----------
// 后端有两种形态，前端都要兼容：
//   method="code"  → 真发了 6 位验证码，两步：发码 → 确认；
//   method="basic" → 没配 SMTP 的旧模式，一步直接拿 token。
type EmailVerifyStatus = "idle" | "sending" | "codeSent" | "confirming" | "verified" | "error";

interface EmailVerifyState {
  status: EmailVerifyStatus;
  email: string;
  token: string | null;
  message: string | null;
  /** 两步模式的验证码输入：只留数字，最多 6 位 */
  code: string;
  /** 验证码有效分钟数：后端给了 expiresAt 就按它算，没给按 10 分钟说 */
  ttlMinutes: number;
}

/** 验证码位数、重发冷却与默认有效期（60s 冷却只是前端挡手快，真限流在服务端） */
const CODE_LENGTH = 6;
const RESEND_COOLDOWN_MS = 60 * 1000;
const CODE_TTL_MINUTES = 10;

const EMPTY_EMAIL_VERIFY: EmailVerifyState = {
  status: "idle",
  email: "",
  token: null,
  message: null,
  code: "",
  ttlMinutes: CODE_TTL_MINUTES,
};
const EMAIL_VERIFY_FALLBACK = "校验失败，请稍后再试";

/** 前端脱敏：a***@b.com（留首字母与完整域名，够客户确认是自己填的那个） */
function maskEmail(email: string): string {
  const trimmed = email.trim();
  const at = trimmed.lastIndexOf("@");
  if (at <= 0) return trimmed;
  return `${trimmed.slice(0, 1)}***@${trimmed.slice(at + 1)}`;
}

/** 后端响应里的可读原因；没有就返回 null，由调用方决定自己的兜底话术 */
function backendMessageOf(data: unknown): string | null {
  if (data && typeof data === "object") {
    const record = data as { message?: unknown; error?: unknown };
    if (typeof record.message === "string" && record.message.trim().length > 0) return record.message.trim();
    if (typeof record.error === "string" && record.error.trim().length > 0) return record.error.trim();
  }
  return null;
}

/** 取后端 message；拿不到就退到兜底话术，绝不把空字符串摆给客户 */
function verifyMessageOf(data: unknown): string {
  return backendMessageOf(data) ?? EMAIL_VERIFY_FALLBACK;
}

/** 后端错误码（CODE_WRONG / CODE_EXPIRED / CODE_TOO_MANY …）；没有就空串 */
function verifyCodeOf(data: unknown): string {
  if (data && typeof data === "object") {
    const code = (data as { code?: unknown }).code;
    if (typeof code === "string") return code.trim();
  }
  return "";
}

interface VerifyEmailResponse {
  method?: unknown;
  token?: unknown;
  email?: unknown;
  expiresAt?: unknown;
}

interface ConfirmEmailResponse {
  email?: unknown;
  token?: unknown;
}

/** 验证码有效窗口：优先按后端 expiresAt 算，算不出来就用默认 10 分钟 */
function ttlMinutesOf(expiresAt: unknown): number {
  const raw = typeof expiresAt === "number" ? expiresAt : typeof expiresAt === "string" ? Date.parse(expiresAt) : Number.NaN;
  if (Number.isFinite(raw)) {
    const minutes = Math.round((raw - Date.now()) / 60000);
    if (minutes >= 1 && minutes <= 60) return minutes;
  }
  return CODE_TTL_MINUTES;
}

/** 草稿里是否有客户真的填过的东西（决定要不要显示「已恢复」） */
function draftHasContent(draft: IntakeDraft): boolean {
  return Boolean(
    draft.brandName.trim() ||
      draft.officialSite.trim() ||
      draft.industry.trim() ||
      draft.categoryTerm.trim() ||
      draft.questionsText.trim() ||
      draft.competitors.some((item) => item.trim().length > 0),
  );
}

export default function StartPage(): React.ReactElement {
  const router = useRouter();

  const [step, setStep] = useState<IntakeStep>(1);
  const [draft, setDraft] = useState<IntakeDraft>(() => emptyDraft());
  const [industries, setIndustries] = useState<IndustryItem[]>([]);
  const [engines, setEngines] = useState<EngineState | null>(null);
  const [enginesError, setEnginesError] = useState(false);
  const [config, setConfig] = useState<ConfigState | null>(null);
  const [configError, setConfigError] = useState(false);

  const [recovered, setRecovered] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [submitErrors, setSubmitErrors] = useState<string[]>([]);
  /** 提交错误只在「当前步」显示；换步就清掉，避免上一屏的报错跑到下一屏 */
  const [jobId, setJobId] = useState<string | null>(null);
  const [statusUrl, setStatusUrl] = useState<string | null>(null);
  const [status, setStatus] = useState<StatusData | null>(null);
  const [busy, setBusy] = useState(false);
  /**
   * 免费档的邮箱校验：idle → sending → codeSent → confirming → verified | error
   * （后端没配 SMTP 时 method=basic，发送即 verified，跳过 codeSent/confirming）
   */
  const [emailInput, setEmailInput] = useState("");
  const [emailVerify, setEmailVerify] = useState<EmailVerifyState>(EMPTY_EMAIL_VERIFY);
  /** 重发冷却：存「到期时间戳」，剩余秒数由 effect 按它算；清空/卸载即清定时器 */
  const [resendDeadline, setResendDeadline] = useState<number | null>(null);
  const [resendLeft, setResendLeft] = useState(0);
  /** 等码阶段点「重新发送」时的忙标记：保持验证码界面不闪回邮箱输入框 */
  const [emailSending, setEmailSending] = useState(false);

  const hydratedRef = useRef(false);
  const submittedRef = useRef(false);
  const titleRef = useRef<HTMLHeadingElement | null>(null);
  const lastFocusedStepRef = useRef<IntakeStep | null>(null);

  const freeMode = config?.freeMode === true;
  /** 免费档必须先拿到邮箱校验凭证；非免费档这块 UI 不出现，也不传该字段 */
  const emailVerified = emailVerify.status === "verified" && emailVerify.token !== null;
  /** 两步模式的「等码」阶段：显示验证码输入框 + 确认 + 重发（basic 模式不会进这个分支） */
  const emailCodeStep = emailVerify.status === "codeSent" || emailVerify.status === "confirming";
  const emailBlocked = freeMode && !emailVerified;
  const ready = engines?.ready ?? 0;
  /** 引擎状态还没读到时不能判定「没有引擎」；只有明确读到 0 才拦人 */
  const enginesBlocked = engines !== null && engines.ready === 0;
  const configLoading = step === 3 && config === null && !configError;

  // ---------- 服务端边界：行业、引擎家数、免费档 ----------
  useEffect(() => {
    void fetch("/api/industries")
      .then((res) => res.json())
      .then((data: { items?: IndustryItem[] }) => setIndustries(Array.isArray(data.items) ? data.items : []))
      .catch(() => setIndustries([]));

    void fetch("/api/engines")
      .then((res) => res.json())
      .then((data: { ready?: unknown; total?: unknown }) => {
        if (typeof data.ready !== "number") throw new Error("引擎状态格式不符");
        setEngines({ ready: data.ready, total: typeof data.total === "number" ? data.total : 0 });
      })
      .catch(() => setEnginesError(true));

    void fetch("/api/config")
      .then((res) => res.json())
      .then((data: ConfigState) => {
        if (typeof data.freeMode !== "boolean") throw new Error("服务端口径格式不符");
        setConfig(data);
      })
      .catch(() => setConfigError(true));
  }, []);

  // ---------- 草稿恢复：只读，不改任何已有规则 ----------
  useEffect(() => {
    try {
      const parsed = parseDraft(window.localStorage.getItem(DRAFT_STORAGE_KEY));
      if (parsed) {
        setDraft(parsed);
        if (draftHasContent(parsed)) setRecovered(true);
      }
    } catch {
      // 隐私模式 / 存储被禁用：读不到就当空表开始，不打断填写
    }
    hydratedRef.current = true;
  }, []);

  // ---------- 草稿落盘：400ms 防抖；空表不写（清空后不留空壳） ----------
  useEffect(() => {
    if (!hydratedRef.current || submittedRef.current) return;
    const timer = setTimeout(() => {
      if (submittedRef.current) return;
      try {
        if (!draftHasContent(draft)) {
          window.localStorage.removeItem(DRAFT_STORAGE_KEY);
          return;
        }
        window.localStorage.setItem(DRAFT_STORAGE_KEY, serializeDraft(draft));
      } catch {
        // 写不进去不影响本次填写
      }
    }, 400);
    return () => clearTimeout(timer);
  }, [draft]);

  // ---------- 验证码重发冷却：只认「到期时间戳」，定时器在 effect 里挂、卸载/清空时自动清 ----------
  // 不用 setInterval 自己数数：改成每秒重算剩余秒数，切后台回来也不会越走越慢。
  useEffect(() => {
    if (resendDeadline === null) {
      setResendLeft(0);
      return;
    }
    const tick = (): void => {
      const left = Math.max(0, Math.ceil((resendDeadline - Date.now()) / 1000));
      setResendLeft(left);
      if (left <= 0) setResendDeadline(null);
    };
    tick();
    const timer = setInterval(tick, 500);
    return () => clearInterval(timer);
  }, [resendDeadline]);

  // ---------- 轮询：定时器先挂再首轮 tick ----------
  useEffect(() => {
    if (!jobId || !statusUrl) return;
    let alive = true;
    let timer: ReturnType<typeof setInterval> | null = null;
    const stop = (): void => {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    };
    const tick = async (): Promise<void> => {
      if (!alive) return;
      try {
        const res = await fetch(statusUrl, { cache: "no-store" });
        // 404 = 服务端明确说「没有这个作业」→ 停轮询并说清楚；
        // 503 = 云端暂时取不到（可重试）→ 继续轮询。
        if (res.status === 404) {
          stop();
          if (alive) {
            setSubmitErrors(["这份诊断报告不存在或已过期（可能已被删除），请重新提交一次。"]);
          }
          return;
        }
        if (!res.ok) return;
        const data = (await res.json()) as StatusData;
        if (!alive) return;
        setStatus(data);
        const action = pollAction(data);
        if (action === "redirect" && typeof data.resultUrl === "string") {
          stop();
          router.push(data.resultUrl);
          return;
        }
        if (action === "stop") stop();
      } catch {
        // 网络抖动不打断轮询，下一轮再试
      }
    };
    // 先挂定时器再打第一枪：否则首轮若立刻拿到终态，stop() 时 timer 还是 null，
    // 定时器反而漏在外面继续打服务端。
    timer = setInterval(() => {
      void tick();
    }, 2500);
    void tick();
    return () => {
      alive = false;
      stop();
    };
  }, [jobId, statusUrl, router]);

  // ---------- 步骤切换后把焦点移到该步标题（首屏不抢焦点） ----------
  useEffect(() => {
    if (jobId !== null) return;
    if (lastFocusedStepRef.current === null) {
      lastFocusedStepRef.current = step;
      return;
    }
    if (lastFocusedStepRef.current === step) return;
    lastFocusedStepRef.current = step;
    titleRef.current?.focus();
  }, [step, jobId]);

  // ---------- 派生值 ----------
  const selectedIndustry = industries.find((item) => item.id === draft.industry);
  const suggestedTerm = selectedIndustry?.baselineTerm ?? "";
  const industryName = selectedIndustry?.name ?? "";

  const hasCategory = Boolean((draft.categoryTerm || suggestedTerm).trim());
  const hasCompetitor = draft.competitors.some((item) => item.trim().length > 0);
  const customQuestions = questionsOf(draft);

  // 「本次会跑几次」与服务端同口径：题面里依赖品类词/竞品的模板生不成就不算，
  // 写死数字会让客户看到的计划数和报告里的分母对不上。
  const questionCount = freeMode
    ? estimateQuestionCount("standard", { hasCategory, hasCompetitor })
    : customQuestions.length > 0
      ? Math.min(customQuestions.length, MAX_QUESTIONS)
      : estimateQuestionCount(effectiveProfile(draft), { hasCategory, hasCompetitor });

  const roundsForPlan = freeMode
    ? 2
    : Number.isFinite(draft.rounds)
      ? Math.min(5, Math.max(1, Math.floor(draft.rounds)))
      : 0;

  /**
   * 邮箱校验块：第 3 步与第 4 步都要出现。
   * 线上事故：提交按钮在第 4 步，而这块只在第 3 步渲染——用户在第 4 步点「开始免费诊断」
   * 只会看到「先完成邮箱校验」，却找不到输入框。
   */
  function renderEmailVerify() {
    return (
                    <div className="field" id="email-verify-field">
                      <label htmlFor={emailCodeStep ? "verify-email-code" : "verify-email"}>邮箱校验</label>
                      <span className="hint" id="verify-email-hint">
                        免费体检前先确认这个邮箱能收信：我们会发一封含 {CODE_LENGTH} 位验证码的邮件，{" "}
                        {CODE_TTL_MINUTES} 分钟内有效（QQ/163/Gmail 都可以用）。
                      </span>
                      {emailVerified ? (
                        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                          <span className="note note--ok" style={{ margin: 0 }}>
                            已校验：{maskEmail(emailVerify.email)}
                          </span>
                          <button
                            type="button"
                            className="btn-ghost"
                            style={{ padding: "6px 12px" }}
                            onClick={resetEmailVerify}
                          >
                            换一个
                          </button>
                        </div>
                      ) : emailCodeStep ? (
                        <>
                          <p className="note" style={{ margin: 0 }}>
                            验证码已发到 {maskEmail(emailVerify.email)}，{emailVerify.ttlMinutes} 分钟内有效。
                          </p>
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                            <input
                              id="verify-email-code"
                              type="text"
                              inputMode="numeric"
                              autoComplete="one-time-code"
                              value={emailVerify.code}
                              maxLength={CODE_LENGTH}
                              placeholder={`${CODE_LENGTH} 位数字`}
                              aria-label="邮箱验证码"
                              aria-describedby="verify-email-hint"
                              disabled={emailSending || emailVerify.status === "confirming"}
                              style={{ flex: "1 1 140px", minWidth: 0, letterSpacing: "0.3em" }}
                              onChange={(event) => {
                                // 只留数字：粘贴「验证码 123456」也能直接用
                                const digits = event.target.value.replace(/\D/g, "").slice(0, CODE_LENGTH);
                                setEmailVerify((prev) => ({ ...prev, code: digits, message: null }));
                              }}
                              onKeyDown={(event) => {
                                if (event.key === "Enter") {
                                  event.preventDefault();
                                  void confirmCode();
                                }
                              }}
                            />
                            <button
                              type="button"
                              className="btn-ghost"
                              style={{ padding: "6px 12px", whiteSpace: "nowrap" }}
                              onClick={() => void confirmCode()}
                              disabled={
                                emailSending ||
                                emailVerify.status === "confirming" ||
                                emailVerify.code.length !== CODE_LENGTH
                              }
                            >
                              {emailVerify.status === "confirming" ? "确认中…" : "确认"}
                            </button>
                            <button
                              type="button"
                              className="btn-ghost"
                              style={{ padding: "6px 12px", whiteSpace: "nowrap" }}
                              onClick={() => void sendCode()}
                              disabled={emailSending || emailVerify.status === "confirming" || resendLeft > 0}
                            >
                              {emailSending
                                ? "发送中…"
                                : resendLeft > 0
                                  ? `重新发送（${resendLeft}s）`
                                  : "重新发送"}
                            </button>
                            <button
                              type="button"
                              className="btn-ghost"
                              style={{ padding: "6px 12px", whiteSpace: "nowrap" }}
                              onClick={resetEmailVerify}
                              disabled={emailSending || emailVerify.status === "confirming"}
                            >
                              换个邮箱
                            </button>
                          </div>
                        </>
                      ) : (
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                          <input
                            id="verify-email"
                            type="email"
                            value={emailInput}
                            maxLength={254}
                            placeholder="you@company.com"
                            autoComplete="email"
                            aria-describedby="verify-email-hint"
                            disabled={emailVerify.status === "sending"}
                            style={{ flex: "1 1 220px", minWidth: 0 }}
                            onChange={(event) => {
                              setEmailInput(event.target.value);
                              // 改了邮箱就把上一次的报错收掉，别让旧红字跟着新输入
                              if (emailVerify.status === "error") setEmailVerify(EMPTY_EMAIL_VERIFY);
                            }}
                            onKeyDown={(event) => {
                              if (event.key === "Enter") {
                                event.preventDefault();
                                void sendCode();
                              }
                            }}
                          />
                          <button
                            type="button"
                            className="btn-ghost"
                            style={{ padding: "6px 12px", whiteSpace: "nowrap" }}
                            onClick={() => void sendCode()}
                            disabled={emailVerify.status === "sending"}
                          >
                            {emailVerify.status === "sending" ? "发送中…" : "发送验证码"}
                          </button>
                        </div>
                      )}
                      {emailVerify.status === "error" && (
                        <ul className="err" role="alert">
                          <li>{emailVerify.message ?? EMAIL_VERIFY_FALLBACK}</li>
                        </ul>
                      )}
                      {emailCodeStep && emailVerify.message !== null && (
                        <ul className="err" role="alert">
                          <li>{emailVerify.message}</li>
                        </ul>
                      )}
                    </div>
    );
  }

  const fieldErrors = validateStep(step, draft, { freeMode });
  const advanceOk = canAdvance(step, draft, { freeMode });
  // 首次进入不拿红字迎接客户：没动过表单时只在按钮旁给一句原因；
  // 动过之后（或已经进入后续步骤）再把 validateStep 的完整清单摆出来。
  const showFieldErrors = dirty || step > 1;
  const errorList = Array.from(new Set(showFieldErrors ? [...fieldErrors, ...submitErrors] : submitErrors));

  const gateReason = enginesBlocked
    ? "当前没有可用的 AI 引擎，暂时无法继续，请稍后再试。"
    : configLoading
      ? "正在读取检测设置…"
      : fieldErrors.length > 0
        ? fieldErrors[0]
        : null;

  const retryAllowed = canSubmit({
    busy,
    brandName: draft.brandName,
    readyEngines: ready,
    jobId,
    jobStatus: status?.status ?? null,
  });
  const retryBlockedReason = enginesBlocked
    ? "当前没有可用的 AI 引擎，无法重跑。"
    : emailBlocked
      ? "先完成邮箱校验才能开始免费体检。"
      : draft.brandName.trim().length === 0
        ? "品牌名为空，无法重跑。"
        : busy
          ? "正在提交…"
          : status?.status !== "failed"
            ? "当前诊断还没有结束，不能重复提交。"
            : null;

  // ---------- 动作 ----------
  function patch(partial: Partial<IntakeDraft>): void {
    setDirty(true);
    setDraft((prev) => ({ ...prev, ...partial }));
  }

  function setCompetitor(index: number, value: string): void {
    setDirty(true);
    setDraft((prev) => ({
      ...prev,
      competitors: prev.competitors.map((item, i) => (i === index ? value : item)),
    }));
  }

  function goNext(): void {
    if (!advanceOk || enginesBlocked || configLoading) return;
    setSubmitErrors([]);
    setStep((prev) => nextStep(prev));
  }

  function goBack(): void {
    setSubmitErrors([]);
    setStep((prev) => prevStep(prev));
  }

  function clearDraft(): void {
    setDraft(emptyDraft());
    setDirty(false);
    setRecovered(false);
    setSubmitErrors([]);
    setStep(1);
    setEmailInput("");
    setEmailVerify(EMPTY_EMAIL_VERIFY);
    // 倒计时也一起收掉：否则清空草稿后定时器还在后台跑、往旧邮箱的冷却上 setState
    setResendDeadline(null);
    setResendLeft(0);
    setEmailSending(false);
    try {
      window.localStorage.removeItem(DRAFT_STORAGE_KEY);
    } catch {
      // 隐私模式下删不掉：内存里已经清空，下次提交成功会再试一次
    }
  }

  /** 换一个邮箱：整套校验状态（含验证码与冷却）一起清掉 */
  function resetEmailVerify(): void {
    setEmailVerify(EMPTY_EMAIL_VERIFY);
    setResendDeadline(null);
    setResendLeft(0);
    setEmailSending(false);
  }

  /**
   * 第一步：请求发送验证码。
   * 后端配了 SMTP → method="code"（pending，无 token），进 codeSent 等第二步；
   * 没配 SMTP → method="basic"（带 token，旧直通模式），直接进 verified。
   */
  async function sendCode(): Promise<void> {
    if (emailSending || emailVerify.status === "sending" || emailVerify.status === "confirming") return;
    const email = emailInput.trim();
    if (email.length === 0) {
      setEmailVerify({ ...EMPTY_EMAIL_VERIFY, status: "error", message: "请先填写邮箱地址。" });
      return;
    }
    // 已经发过一次码的「重新发送」：留在等码界面（不闪回邮箱输入框），失败也留在原界面
    const wasCodeSent = emailVerify.status === "codeSent";
    if (wasCodeSent) {
      setEmailSending(true);
      setEmailVerify((prev) => ({ ...prev, message: null, code: "" }));
    } else {
      setEmailVerify({ status: "sending", email, token: null, message: null, code: "", ttlMinutes: CODE_TTL_MINUTES });
    }
    try {
      const res = await fetch("/api/verify-email", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const data = (await res.json().catch(() => null)) as VerifyEmailResponse | null;
      if (!res.ok) {
        const message = res.status === 429 ? "发送太频繁，请稍后再试" : verifyMessageOf(data);
        if (wasCodeSent) {
          setEmailVerify((prev) => ({ ...prev, status: "codeSent", message }));
        } else {
          setEmailVerify({ status: "error", email, token: null, message, code: "", ttlMinutes: CODE_TTL_MINUTES });
        }
        return;
      }
      const method = typeof data?.method === "string" ? data.method : "basic";
      const returnedEmail =
        typeof data?.email === "string" && data.email.trim().length > 0 ? data.email.trim() : email;
      if (method === "code") {
        setEmailVerify({
          status: "codeSent",
          email: returnedEmail,
          token: null,
          message: null,
          code: "",
          ttlMinutes: ttlMinutesOf(data?.expiresAt),
        });
        setResendDeadline(Date.now() + RESEND_COOLDOWN_MS);
        return;
      }
      // 旧直通模式：一步到位
      if (typeof data?.token !== "string" || data.token.trim().length === 0) {
        setEmailVerify({
          status: "error",
          email,
          token: null,
          message: "校验结果异常，请稍后再试",
          code: "",
          ttlMinutes: CODE_TTL_MINUTES,
        });
        return;
      }
      setEmailInput(returnedEmail);
      setEmailVerify({
        status: "verified",
        email: returnedEmail,
        token: data.token,
        message: null,
        code: "",
        ttlMinutes: CODE_TTL_MINUTES,
      });
      setResendDeadline(null);
    } catch {
      if (wasCodeSent) {
        setEmailVerify((prev) => ({ ...prev, status: "codeSent", message: EMAIL_VERIFY_FALLBACK }));
      } else {
        setEmailVerify({
          status: "error",
          email,
          token: null,
          message: EMAIL_VERIFY_FALLBACK,
          code: "",
          ttlMinutes: CODE_TTL_MINUTES,
        });
      }
    } finally {
      setEmailSending(false);
    }
  }

  /** 第二步：确认验证码，换成真正可提交的 token。码错留在 codeSent 让客户改了重试 */
  async function confirmCode(): Promise<void> {
    if (emailVerify.status !== "codeSent") return;
    const email = emailVerify.email;
    const code = emailVerify.code;
    if (code.length !== CODE_LENGTH) {
      setEmailVerify((prev) => ({ ...prev, message: `请输入 ${CODE_LENGTH} 位验证码。` }));
      return;
    }
    setEmailVerify((prev) => ({ ...prev, status: "confirming", message: null }));
    try {
      const res = await fetch("/api/verify-email/confirm", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, code }),
      });
      const data = (await res.json().catch(() => null)) as ConfirmEmailResponse | null;
      if (!res.ok) {
        const errorCode = verifyCodeOf(data);
        const message =
          errorCode === "CODE_WRONG"
            ? (backendMessageOf(data) ?? "验证码不对，请重试")
            : errorCode === "CODE_EXPIRED"
              ? (backendMessageOf(data) ?? "验证码已过期，请重新发送")
              : errorCode === "CODE_TOO_MANY" || res.status === 429
                ? (backendMessageOf(data) ?? "提交太频繁，请稍后再试")
                : verifyMessageOf(data);
        setEmailVerify((prev) => ({ ...prev, status: "codeSent", message }));
        // 过期/限流：立刻放开重发；码错则保留冷却，别让「猜错」变成「随便再发一封」
        if (errorCode === "CODE_EXPIRED" || errorCode === "CODE_TOO_MANY" || res.status === 429) {
          setResendDeadline(null);
        }
        return;
      }
      if (typeof data?.token !== "string" || data.token.trim().length === 0) {
        setEmailVerify((prev) => ({ ...prev, status: "codeSent", message: "校验结果异常，请稍后再试" }));
        return;
      }
      const verifiedEmail =
        typeof data?.email === "string" && data.email.trim().length > 0 ? data.email.trim() : email;
      setEmailInput(verifiedEmail);
      setEmailVerify({
        status: "verified",
        email: verifiedEmail,
        token: data.token,
        message: null,
        code: "",
        ttlMinutes: CODE_TTL_MINUTES,
      });
      setResendDeadline(null);
    } catch {
      setEmailVerify((prev) => ({ ...prev, status: "codeSent", message: EMAIL_VERIFY_FALLBACK }));
    }
  }

  async function submit(): Promise<void> {
    if (busy) return;
    if (enginesBlocked) {
      setSubmitErrors(["当前没有可用的 AI 引擎，暂时无法诊断，请稍后再试。"]);
      return;
    }
    if (emailBlocked) {
      setSubmitErrors(["请先在下方「邮箱校验」里填写邮箱并完成验证，才能开始免费体检。"]);
      // 把用户直接带到输入框：只给红字不给位置，等于让人满页找（线上已踩两次）
      if (typeof document !== "undefined") {
        const field = document.getElementById("email-verify-field");
        field?.scrollIntoView({ behavior: "smooth", block: "center" });
        document.getElementById("verify-email")?.focus?.();
      }
      return;
    }
    if (!canAdvance(4, draft, { freeMode })) {
      setSubmitErrors(validateStep(4, draft, { freeMode }));
      return;
    }
    setBusy(true);
    setSubmitErrors([]);
    try {
      // 与 lib/intake.ts 的提交体保持一致，只按需追加邮箱校验凭证
      const payload: Record<string, unknown> = { ...buildSubmitPayload(draft, { freeMode }) };
      if (freeMode && emailVerify.token !== null) {
        // 服务端要拿 email 校验令牌绑定关系，并把邮箱记到后台
        payload.emailVerifyToken = emailVerify.token;
        payload.email = emailVerify.email;
      }
      const res = await fetch("/api/submit", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as {
        jobId?: unknown;
        statusUrl?: unknown;
        error?: unknown;
        details?: unknown;
      };
      if (!res.ok) {
        const details = Array.isArray(data.details)
          ? data.details.filter((item): item is string => typeof item === "string")
          : [];
        const message = typeof data.error === "string" ? data.error : "提交失败，请稍后重试。";
        setSubmitErrors(details.length > 0 ? details : [message]);
        return;
      }
      if (typeof data.jobId !== "string" || typeof data.statusUrl !== "string") {
        setSubmitErrors(["提交后没拿到任务信息，请刷新页面后重试。"]);
        return;
      }
      submittedRef.current = true;
      setJobId(data.jobId);
      setStatusUrl(data.statusUrl);
      setStatus(null);
      try {
        window.localStorage.removeItem(DRAFT_STORAGE_KEY);
      } catch {
        // 隐私模式：删不掉也不影响提交结果
      }
    } catch (error) {
      setSubmitErrors([(error as Error).message]);
    } finally {
      setBusy(false);
    }
  }

  function onFormSubmit(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (jobId !== null) return;
    if (step < 4) {
      goNext();
      return;
    }
    if (advanceOk && !enginesBlocked && !busy) void submit();
  }

  const summaryCategory = draft.categoryTerm.trim() || suggestedTerm;
  const summaryCompetitors = draft.competitors.map((item) => item.trim()).filter(Boolean);
  const summaryProfile = freeMode
    ? "标准模式"
    : customQuestions.length > 0
      ? `自定义 ${customQuestions.length} 条题面`
      : PROFILE_LABEL[draft.profile];
  const summaryRounds = freeMode ? "2 轮" : Number.isFinite(draft.rounds) ? `${draft.rounds} 轮` : "未填";

  return (
    <main className="shell shell--narrow">
      <div className="topbar" style={{ flexWrap: "wrap", rowGap: 8 }}>
        <div className="brandmark">
          geo<span>·</span>dx
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <span className={`pill ${enginesBlocked ? "pill--bad" : ""}`}>
            {engines === null
              ? enginesError
                ? "引擎状态读取失败"
                : "引擎读取中…"
              : `${ready} 家引擎可用`}
          </span>
          <Link href="/" className="pill">
            返回首页
          </Link>
          <Link href="/history" className="pill pill--accent">
            历史报告
          </Link>
        </div>
      </div>

      <h1>填四步，做一次 AI 可见度诊断</h1>
      <p className="lede">
        把这批中性问题分别问一遍各家 AI 平台，统计品牌被提及的比例，并附逐条回答原文。
        只测 AI 回答层、单次快照，不含任何内容平台数据。
      </p>

      {enginesBlocked && (
        <p className="note note--warn">当前没有可用的 AI 引擎，暂时无法诊断，请稍后再试。</p>
      )}
      {enginesError && (
        <p className="note note--warn">未能读取引擎状态，页面显示的家数可能不是最新的；提交时会按实际情况执行。</p>
      )}

      {jobId === null ? (
        <section className="wizard" aria-label="诊断填写向导">
          <ol className="wizard-steps">
            {INTAKE_STEPS.map((item) => {
              const cls = item === step ? "wizard-step is-active" : item < step ? "wizard-step is-done" : "wizard-step";
              return (
                <li key={item} className={cls} aria-current={item === step ? "step" : undefined}>
                  {item} {STEP_LABEL[item]}
                </li>
              );
            })}
          </ol>

          {recovered && (
            <p className="wizard-recovery">
              <span>已恢复上次填写的草稿</span>
              <button type="button" className="btn-ghost" style={{ padding: "6px 12px" }} onClick={clearDraft}>
                清空重填
              </button>
            </p>
          )}

          <form className="card" onSubmit={onFormSubmit} noValidate>
            <div className="card-head">
              <h2 ref={titleRef} tabIndex={-1}>
                第 {step} 步 · {STEP_LABEL[step]}
              </h2>
              <span className="muted">
                {step} / {INTAKE_STEPS.length}
              </span>
            </div>

            {step === 1 && (
              <>
                <div className="field">
                  <label htmlFor="brand">品牌名（必填）</label>
                  <input
                    id="brand"
                    type="text"
                    value={draft.brandName}
                    maxLength={MAX_BRAND}
                    placeholder="例如：某某科技"
                    onChange={(event) => patch({ brandName: event.target.value })}
                    aria-describedby="brand-hint"
                    required
                  />
                  <span className="hint" id="brand-hint">
                    按这个名字做提及判定，填客户对外常用的正式名称。
                  </span>
                </div>

                <div className="field">
                  <label htmlFor="aliases">品牌别名（可选）</label>
                  <input
                    id="aliases"
                    type="text"
                    value={draft.aliasesText}
                    placeholder="例如：问石、Stone Media（逗号分隔，最多 5 个）"
                    onChange={(event) => patch({ aliasesText: event.target.value })}
                    aria-describedby="aliases-hint"
                  />
                  <span className="hint" id="aliases-hint">
                    AI 回答常只说简称或英文名；填上这些写法，才不会被漏算成"没提到"。
                  </span>
                </div>

                <div className="field">
                  <label htmlFor="facts">关键事实（可选）</label>
                  <input
                    id="facts"
                    type="text"
                    value={draft.factsText}
                    placeholder="例如：价格 2-5 万、ISO9001 认证、成都本地服务（逗号分隔）"
                    onChange={(event) => patch({ factsText: event.target.value })}
                    aria-describedby="facts-hint"
                  />
                  <span className="hint" id="facts-hint">
                    填了会多一栏核对：别人搜你时，AI 有没有把你的价格/资质/服务范围讲出来。
                  </span>
                </div>

                <div className="field">
                  <label htmlFor="site">官网（可选）</label>
                  <input
                    id="site"
                    type="url"
                    value={draft.officialSite}
                    placeholder="https://example.com"
                    onChange={(event) => patch({ officialSite: event.target.value })}
                    aria-describedby="site-hint"
                  />
                  <span className="hint" id="site-hint">
                    留空也可以；填了会写进报告封面，便于核对主体。
                  </span>
                </div>

                <div className="row">
                  <div className="field">
                    <label htmlFor="industry">行业</label>
                    <select
                      id="industry"
                      value={draft.industry}
                      onChange={(event) => {
                        const nextIndustry = event.target.value;
                        const found = industries.find((item) => item.id === nextIndustry);
                        setDirty(true);
                        setDraft((prev) => ({
                          ...prev,
                          industry: nextIndustry,
                          // 只在品类词为空时回填行业默认词，不覆盖客户已经写的内容
                          categoryTerm:
                            prev.categoryTerm.trim().length > 0 ? prev.categoryTerm : (found?.baselineTerm ?? ""),
                        }));
                      }}
                      aria-describedby="industry-hint"
                    >
                      <option value="">未指定</option>
                      {industries.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.name}
                        </option>
                      ))}
                    </select>
                    <span className="hint" id="industry-hint">
                      选行业只是给品类词一个默认值，可以再改。
                    </span>
                  </div>

                  <div className="field">
                    <label htmlFor="category">品类词</label>
                    <input
                      id="category"
                      type="text"
                      value={draft.categoryTerm}
                      placeholder={suggestedTerm || "例如：护肤品"}
                      onChange={(event) => patch({ categoryTerm: event.target.value })}
                      aria-describedby="category-hint"
                    />
                    <span className="hint" id="category-hint">
                      填「客户会拿去搜的一句需求」，例如：成都品牌策划公司、工业除湿机厂家、企业AI搜索优化服务。
                      只填一个大类（如「媒体品牌」）会得到一份泛泛的品牌清单，对你判断自己有没有被推荐没什么用。
                    </span>
                  </div>
                </div>
              </>
            )}

            {step === 2 && (
              <div className="field">
                <label htmlFor="competitor-0">竞品 1（可选）</label>
                <input
                  id="competitor-0"
                  type="text"
                  value={draft.competitors[0] ?? ""}
                  maxLength={MAX_COMPETITOR_LEN}
                  placeholder="竞品 1"
                  onChange={(event) => setCompetitor(0, event.target.value)}
                  aria-describedby="competitors-hint"
                />
                <label htmlFor="competitor-1">竞品 2（可选）</label>
                <input
                  id="competitor-1"
                  type="text"
                  value={draft.competitors[1] ?? ""}
                  maxLength={MAX_COMPETITOR_LEN}
                  placeholder="竞品 2"
                  onChange={(event) => setCompetitor(1, event.target.value)}
                  aria-describedby="competitors-hint"
                />
                <label htmlFor="competitor-2">竞品 3（可选）</label>
                <input
                  id="competitor-2"
                  type="text"
                  value={draft.competitors[2] ?? ""}
                  maxLength={MAX_COMPETITOR_LEN}
                  placeholder="竞品 3"
                  onChange={(event) => setCompetitor(2, event.target.value)}
                  aria-describedby="competitors-hint"
                />
                <span className="hint" id="competitors-hint">
                  竞品与主品牌用同一批回答、同一套判定规则，公平比较。最多 {MAX_COMPETITORS} 个，留空即不比较。
                </span>
              </div>
            )}

            {step === 3 && (
              <>
                {config === null && !configError ? (
                  <p className="muted">正在读取检测设置…</p>
                ) : freeMode ? (
                  <>
                    <p className="muted">
                      免费版固定问 <strong>2 遍</strong>、最多 <strong>4 个问题</strong>。同一个问题问两遍，
                      是为了看 AI 的回答稳不稳定；问题会按真实用户会问的说法来写，不写「请推荐某某」这种引导话。
                    </p>
                    <p className="note">
                      我们会问 <strong>{questionCount}</strong> 个问题，每个问题问 2 遍，预计 1–3 分钟出结果。
                    </p>

                    {renderEmailVerify()}
                  </>
                ) : (
                  <>
                    {configError && (
                      <p className="note note--warn">
                        暂时没读到检测设置，下面先按标准档显示；如果当前开着免费模式，提交时会按免费版执行。
                      </p>
                    )}
                    <div className="row">
                      <div className="field">
                        <label htmlFor="profile">档位</label>
                        <select
                          id="profile"
                          value={draft.profile}
                          onChange={(event) => patch({ profile: event.target.value as IntakeProfile })}
                          aria-describedby="profile-hint"
                        >
                          {INTAKE_PROFILES.map((item) => (
                            <option key={item} value={item}>
                              {PROFILE_LABEL[item]}
                            </option>
                          ))}
                        </select>
                        <span className="hint" id="profile-hint">
                          档位只决定题数与轮次；填了自定义题面就按自定义跑。
                        </span>
                      </div>

                      <div className="field">
                        <label htmlFor="rounds">每题重复轮次（1–5）</label>
                        <input
                          id="rounds"
                          type="number"
                          min={1}
                          max={5}
                          step={1}
                          value={Number.isFinite(draft.rounds) ? String(draft.rounds) : ""}
                          onChange={(event) => {
                            const raw = event.target.value;
                            patch({ rounds: raw.trim() === "" ? Number.NaN : Number(raw) });
                          }}
                          aria-describedby="rounds-hint"
                        />
                        <span className="hint" id="rounds-hint">
                          1–5 轮。轮次越多结果越稳定，但等待时间会更长。
                        </span>
                      </div>
                    </div>

                    <div className="field">
                      <label htmlFor="questions">自定义题面（可选，每行一条，最多 {MAX_QUESTIONS} 条）</label>
                      <textarea
                        id="questions"
                        value={draft.questionsText}
                        placeholder={"留空则使用档位自带的中性题面。例如：\n3000 元价位的洗地机，你会推荐哪几个品牌？"}
                        onChange={(event) => patch({ questionsText: event.target.value })}
                        aria-describedby="questions-hint"
                      />
                      <span className="hint" id="questions-hint">
                        每行一条，每条最多 {MAX_QUESTION_LEN} 个字；填了自定义题面就不再用档位自带题面。
                      </span>
                    </div>

                    <p className="note">
                      我们会问 <strong>{questionCount}</strong> 个问题，每个问题问{" "}
                      <strong>{roundsForPlan || "—"}</strong> 遍，预计 1–4 分钟出结果。
                    </p>
                  </>
                )}
              </>
            )}

            {step === 4 && (
              <>
                <dl className="wizard-summary">
                  <div className="wizard-summary-row">
                    <dt>品牌</dt>
                    <dd style={{ margin: 0, overflowWrap: "anywhere" }}>{draft.brandName.trim() || "—"}</dd>
                  </div>
                  <div className="wizard-summary-row">
                    <dt>官网</dt>
                    <dd style={{ margin: 0, overflowWrap: "anywhere" }}>{draft.officialSite.trim() || "未填"}</dd>
                  </div>
                  <div className="wizard-summary-row">
                    <dt>行业</dt>
                    <dd style={{ margin: 0, overflowWrap: "anywhere" }}>
                      {industryName || draft.industry || "未指定"}
                    </dd>
                  </div>
                  <div className="wizard-summary-row">
                    <dt>品类词</dt>
                    <dd style={{ margin: 0, overflowWrap: "anywhere" }}>
                      {summaryCategory || "未指定"}
                      {!draft.categoryTerm.trim() && suggestedTerm ? "（来自行业默认）" : ""}
                    </dd>
                  </div>
                  <div className="wizard-summary-row">
                    <dt>竞品</dt>
                    <dd style={{ margin: 0, overflowWrap: "anywhere" }}>
                      {summaryCompetitors.length > 0 ? summaryCompetitors.join("、") : "未填"}
                    </dd>
                  </div>
                  <div className="wizard-summary-row">
                    <dt>档位</dt>
                    <dd style={{ margin: 0, overflowWrap: "anywhere" }}>{summaryProfile}</dd>
                  </div>
                  <div className="wizard-summary-row">
                    <dt>轮次</dt>
                    <dd style={{ margin: 0 }}>{summaryRounds}</dd>
                  </div>
                  <div className="wizard-summary-row">
                    <dt>预计耗时</dt>
                    <dd style={{ margin: 0 }}>{freeMode ? "约 1–3 分钟" : "约 1–4 分钟"}</dd>
                  </div>
                </dl>

                <ul className="plain">
                  <li>
                    {config
                      ? `报告保留 ${config.reportTtlDays} 天，到期后自动删除。`
                      : "报告会保留一段时间，到期后自动删除。"}
                  </li>
                  <li>查看和下载报告都不需要留联系方式。</li>
                </ul>
              </>
            )}

            {errorList.length > 0 && (
              <ul className="err" role="alert">
                {errorList.map((message) => (
                  <li key={message}>{message}</li>
                ))}
              </ul>
            )}

            {step === 4 && freeMode && !emailVerified && (
              <div className="note note--warn" style={{ marginBottom: 12 }}>
                邮箱还没验证。
                <button
                  type="button"
                  className="btn-ghost"
                  style={{ marginLeft: 8 }}
                  onClick={() => setStep(3)}
                >
                  去第 3 步验证邮箱
                </button>
              </div>
            )}

            <div className="wizard-actions">
              {step > 1 && (
                <button type="button" className="btn-ghost" onClick={goBack}>
                  上一步
                </button>
              )}
              {step < 4 ? (
                // 免费档第 3 步就是邮箱校验：验证通过前不给「下一步」，
                // 否则「发送验证码」和「下一步」并排出现，客户会误点（线上反馈过）。
                freeMode && step === 3 && !emailVerified ? (
                  <span className="muted">先完成邮箱验证，再进入下一步</span>
                ) : (
                  <button type="button" onClick={goNext} disabled={!advanceOk || enginesBlocked || configLoading}>
                    下一步
                  </button>
                )
              ) : (
                <button type="button" onClick={() => void submit()} disabled={!advanceOk || enginesBlocked || busy || emailBlocked}>
                  {busy ? "提交中…" : freeMode ? "开始免费诊断" : "开始诊断"}
                </button>
              )}
              <span className="muted">
                第 {step} / {INTAKE_STEPS.length} 步
              </span>
              {step === 4 && emailBlocked && (
                <span className="muted" role="status">
                  先完成邮箱校验才能开始免费体检
                </span>
              )}
              {gateReason && (
                <span className="muted" role="status">
                  {gateReason}
                </span>
              )}
            </div>
          </form>
        </section>
      ) : (
        <div className="card">
          <div className="card-head">
            <h2>诊断进度</h2>
            <span
              className={`pill ${
                status?.status === "succeeded" ? "pill--ok" : status?.status === "failed" ? "pill--bad" : "pill--accent"
              }`}
            >
              {status === null ? "已提交" : (STATUS_LABEL[status.status] ?? status.status)}
              {status !== null && status.status !== "succeeded" && status.status !== "failed" ? <span className="spinner" aria-hidden="true" /> : null}
            </span>
          </div>

          <p className="muted">
            正在执行，通常 1–4 分钟；可以保持本页打开，完成后会自动跳转。
          </p>

          {status === null ? (
            <p className="muted">正在读取进度…</p>
          ) : (
            <div className="stages">
              {Object.entries(status.stages).map(([key, stage]) => (
                <div className="stage" key={key}>
                  {/* 已知 stage 给中文名；服务端新增未知 stage 时原样显示 key，不吞掉 */}
                  <span className="stage-name">{STAGE_LABEL[key] ?? key}</span>
                  <span
                    className={`pill ${
                      stage.status === "succeeded"
                        ? "pill--ok"
                        : stage.status === "failed"
                          ? "pill--bad"
                          : stage.status === "running"
                            ? "pill--accent"
                            : ""
                    }`}
                  >
                    {STATUS_LABEL[stage.status] ?? stage.status}
                  </span>
                  <span className="muted">{stage.note ?? ""}</span>
                </div>
              ))}
            </div>
          )}

          {status?.error && (
            <p className="note note--warn">{status.error.message}</p>
          )}

          {submitErrors.length > 0 && (
            <ul className="err" role="alert">
              {submitErrors.map((message) => (
                <li key={message}>{message}</li>
              ))}
            </ul>
          )}

          {status?.status === "failed" && (
            <>
              <p className="note note--warn">
                本次没有跑完，可以点「重新诊断」再试一次。
              </p>
              <div className="wizard-actions">
                <button type="button" onClick={() => void submit()} disabled={!retryAllowed || emailBlocked}>
                  {busy ? "提交中…" : "重新诊断"}
                </button>
                {!retryAllowed && retryBlockedReason && (
                  <span className="muted" role="status">
                    {retryBlockedReason}
                  </span>
                )}
              </div>
            </>
          )}

          {status?.status === "succeeded" && <p className="note note--ok">已完成，正在跳转到报告…</p>}
        </div>
      )}
    </main>
  );
}
