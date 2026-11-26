// ============================================================
// Wilson 95% 置信区间：提及率的区间估计口径
//
// 口径来源：.spec-workflow/geo-app-quality/sop-pipeline-design.md §6.1–6.2
//   p̂     = Σ mentioned / n_valid          // 分母只含 valid=true
//   center = (p̂ + z²/(2n)) / (1 + z²/n)
//   half   = z * sqrt(p̂(1-p̂)/n + z²/(4n²)) / (1 + z²/n)
//   CI     = [max(0, center-half), min(1, center+half)]
//   z      = 1.959963985（95% 双侧，写死，不交给调用方随手改）
//
// 禁止事项（口径写死，不交给模型）：
//   - 禁止把 n=0（没测到）写成 p=0 或 ci=[0,0]，必须返回 null；
//   - 禁止对 p=0/1 用正态近似（正态近似在边界退化成 [0,0]/[1,1]，
//     Wilson 才是本项目的口径）；
//   - 禁止在本层做业务判断（闸口阈值、是否通过一律留给调用方）。
//
// 本模块全部为纯函数，零依赖：入参不合法抛 TypeError，不做静默纠正。
// ============================================================

/** 95% 双侧标准正态分位数（设计文档 §6.2 写死值） */
export const Z_95 = 1.959963985;

/** 提及率统计：p 与 ci95 为 null 表示「没测到」，不等于 0 */
export interface RateStat {
  /** 提及率 p̂；n=0 时为 null */
  p: number | null;
  /** 有效样本数（分母） */
  n: number;
  /** Wilson 95% 区间；n=0 时为 null */
  ci95: [number, number] | null;
}

/** 四舍五入到 4 位小数（并消除 -0，保证断言里 0 与 -0 不打架） */
function round4(value: number): number {
  const rounded = Math.round(value * 1e4) / 1e4;
  return rounded === 0 ? 0 : rounded;
}

/** 校验「非负安全整数」，否则抛 TypeError（不做静默取整） */
function assertCount(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(`${name} 必须是非负安全整数，收到：${String(value)}`);
  }
}

/**
 * 计算 Wilson 95% 区间。
 *
 * @param successes 提及次数，必须是非负安全整数且 <= n
 * @param n 有效样本数，必须是非负安全整数
 * @param z 标准正态分位数，缺省 1.959963985（95% 双侧）
 * @returns [lower, upper]，两端均截断到 [0,1] 并四舍五入到 4 位小数；
 *          n === 0 时返回 null（禁止用 [0,0] 代替）
 */
export function wilsonInterval(
  successes: number,
  n: number,
  z: number = Z_95
): [number, number] | null {
  assertCount(successes, "successes");
  assertCount(n, "n");
  if (successes > n) {
    throw new TypeError(`successes 不能大于 n，收到：successes=${successes}, n=${n}`);
  }
  if (!Number.isFinite(z) || z <= 0) {
    throw new TypeError(`z 必须是有限正数，收到：${String(z)}`);
  }

  // n=0 没有样本，区间无定义——返回 null，绝不返回 [0,0]
  if (n === 0) return null;

  const p = successes / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;

  // 截断到 [0,1]：Wilson 的解析上下界本就在区间内，截断只为吸收浮点误差
  const lower = Math.max(0, center - half);
  const upper = Math.min(1, center + half);

  return [round4(lower), round4(upper)];
}

/**
 * 组装一条提及率统计。
 *
 * - n === 0 → { p: null, n: 0, ci95: null }（「没测到」，不是 0 分）
 * - 否则 p 与 ci95 四舍五入到 4 位小数，n 原样返回
 */
export function rateStat(successes: number, n: number): RateStat {
  assertCount(successes, "successes");
  assertCount(n, "n");
  if (successes > n) {
    throw new TypeError(`successes 不能大于 n，收到：successes=${successes}, n=${n}`);
  }

  if (n === 0) {
    return { p: null, n: 0, ci95: null };
  }

  // ci95 与 wilsonInterval 走同一条计算路径，保证两处数值逐位一致
  return { p: round4(successes / n), n, ci95: wilsonInterval(successes, n) };
}
