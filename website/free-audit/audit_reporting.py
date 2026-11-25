"""Render one immutable run snapshot. No network or model calls."""
from __future__ import annotations

import html
import json
from io import BytesIO
from pathlib import Path
from typing import Any

from docx import Document
from docx.shared import Pt
from jinja2 import Environment
from reportlab.lib import colors
from reportlab.lib.enums import TA_LEFT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import PageBreak, Paragraph, SimpleDocTemplate, Spacer

GROUPS = {"category_need": "品类需求问题（不含品牌名）", "brand_awareness": "品牌认知问题（含品牌名）"}
STATUSES = {"mentioned": "本次回答提到品牌", "not_mentioned": "本次回答未提到品牌", "unavailable": "本次未获得有效回答"}


def display(value: Any) -> str:
    return "N/A" if value is None or value == "" else str(value)


def _report_xml_escape(value: Any) -> str:
    # ReportLab Paragraph XML and docx paragraph text: escape &, <, > first so
    # model text containing <script> or &amp; cannot inject markup into the file.
    return html.escape(str(value), quote=False)


def report_html(snapshot: dict[str, Any]) -> str:
    env = Environment(autoescape=True)
    template = env.from_string("""<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>GEO 诊断报告 {{ subject.brand }}</title><style>
body{font-family:'Microsoft YaHei',sans-serif;max-width:960px;margin:40px auto;padding:0 24px;color:#101214;line-height:1.7}h1{font-size:32px}h2{border-top:3px solid #002fa7;padding-top:16px;margin-top:40px}h3{margin-bottom:6px}.meta,.note{color:#59616b;font-size:13px}.score{font-size:38px;color:#002fa7}.rec{border-top:1px solid #c8cdd3;padding:16px 0}.answer{white-space:pre-wrap;background:#f3f5f7;padding:20px;overflow-wrap:anywhere}.citation{font-size:13px;margin:8px 0;overflow-wrap:anywhere}li{margin:8px 0}@media print{body{margin:0}.answer{background:#fff;border:1px solid #ccc}h2{break-after:avoid}.rec{break-inside:avoid}}</style></head><body>
<h1>GEO 免费诊断报告</h1><p class="meta">run_id: {{ run_id }} · 完成：{{ finished_at or '部分完成' }} · 状态：{{ status }}</p><p><strong>{{ subject.brand }}</strong><br>{{ subject.website_url }}<br>{{ subject.industry_label }}</p>
<h2>官网技术就绪度</h2>{% if website %}<p class="score">{{ website.score if website.score is not none else 'N/A' }}</p><p>等级：{{ website.grade or 'N/A' }} · 通过：{{ website.checks_passed if website.checks_passed is not none else 'N/A' }} / {{ website.checks_run or 'N/A' }}</p>{% if website.status != 'completed' %}<p><strong>本次未形成有效评分：</strong>{{ website.error_message or '抓取失败，兜底分数未采用。' }}</p>{% endif %}<h3>优先修复建议</h3>{% for item in website.recommendations %}<div class="rec"><h3>{{ loop.index }}. {{ item.title }}</h3><p><strong>责任角色：</strong>{{ item.owner }}</p><p>{{ item.action }}</p>{% if item.evidence %}<p class="note">证据：{{ item.evidence }}</p>{% endif %}</div>{% endfor %}{% else %}<p>本次未执行官网体检。</p>{% endif %}
<h2>品牌双问观察</h2><p class="note">单次 DeepSeek API 快照，不代表其他平台、整体提及率或稳定排名。</p>{% for answer in brand_observation %}<article><h3>{{ groups[answer.question_group] or answer.question_group }}</h3><p><strong>问题：</strong>{{ answer.question_text }}</p><p>{{ statuses[answer.mention_status] or answer.mention_status }}</p>{% if answer.raw_output %}<div class="answer">{{ answer.raw_output }}</div>{% else %}<p>本次无有效回答（{{ answer.error_code or 'unavailable' }}），不等于未提及。</p>{% endif %}<p class="meta">{{ answer.provider }} / {{ answer.model }} · 完整回答 SHA-256: {{ answer.output_sha256 or 'N/A' }}</p><h4>实际工具轨迹</h4>{% for trace in answer.tool_trace %}<p class="citation">{{ trace.kind or trace.type }} / {{ trace.status }} · {{ trace.action }}</p>{% else %}<p class="note">本次未返回联网工具轨迹。</p>{% endfor %}<h4>实际引用</h4>{% for citation in answer.citations %}<p class="citation"><a href="{{ citation.url }}" rel="noopener noreferrer nofollow">{{ citation.title or citation.url }}</a><br>{{ citation.snippet or '' }}</p>{% else %}<p class="note">无已关联的真实引用。</p>{% endfor %}</article>{% else %}<p>本次未执行真实品牌观察，未生成模拟回答。</p>{% endfor %}
<h2>边界说明</h2><ul>{% for item in limitations %}<li>{{ item }}</li>{% endfor %}</ul><p class="meta">问题集版本：{{ question_set_version }} · 指纹：{{ question_set_fingerprint }} · 快照 SHA-256：{{ snapshot_sha256 }}</p></body></html>""")
    return template.render(**snapshot, groups=GROUPS, statuses=STATUSES)


def report_docx(snapshot: dict[str, Any]) -> bytes:
    doc = Document()
    doc.add_heading("GEO 免费诊断报告", 0)
    subject = snapshot["subject"]
    doc.add_paragraph(f"{subject['brand']} · {subject['website_url']} · {subject['industry_label']}")
    doc.add_paragraph(f"run_id: {snapshot['run_id']} · 状态: {snapshot['status']} · 完成: {display(snapshot.get('finished_at'))}")
    website = snapshot.get("website")
    doc.add_heading("官网技术就绪度", level=1)
    if website:
        doc.add_paragraph(f"评分: {display(website.get('score'))} · 等级: {display(website.get('grade'))} · 通过: {display(website.get('checks_passed'))}/{display(website.get('checks_run'))}")
        if website["status"] != "completed":
            doc.add_paragraph("本次未形成有效评分；抓取失败兜底分数未采用。")
        for index, item in enumerate(website.get("recommendations") or [], 1):
            doc.add_heading(f"{index}. {item['title']}", level=2)
            doc.add_paragraph(f"责任角色：{item['owner']}\n{item['action']}")
            if item.get("evidence"):
                doc.add_paragraph(f"证据：{item['evidence']}")
    else:
        doc.add_paragraph("本次未执行官网体检。")
    doc.add_heading("品牌双问观察", level=1)
    for answer in snapshot.get("brand_observation") or []:
        doc.add_heading(GROUPS.get(answer["question_group"], answer["question_group"]), level=2)
        doc.add_paragraph(f"问题：{answer['question_text']}")
        doc.add_paragraph(STATUSES.get(answer["mention_status"], answer["mention_status"]))
        doc.add_paragraph(answer.get("raw_output") or f"本次无有效回答（{answer.get('error_code') or 'unavailable'}），不等于未提及。")
        doc.add_paragraph(f"{answer.get('provider')} / {answer.get('model')} · 完整回答 SHA-256: {display(answer.get('output_sha256'))}")
        doc.add_paragraph("实际工具轨迹：" + (json.dumps(answer["tool_trace"], ensure_ascii=False) if answer["tool_trace"] else "本次未返回联网工具轨迹。"))
        for citation in answer.get("citations") or []:
            doc.add_paragraph(f"引用：{citation.get('title') or citation['url']}\n{citation['url']}")
    if not snapshot.get("brand_observation"):
        doc.add_paragraph("本次未执行真实品牌观察，未生成模拟回答。")
    doc.add_heading("边界说明", level=1)
    for item in snapshot.get("limitations") or []:
        doc.add_paragraph(item, style="List Bullet")
    doc.add_paragraph(f"问题集版本：{snapshot['question_set_version']} · 指纹：{snapshot.get('question_set_fingerprint')}\n快照 SHA-256：{snapshot['snapshot_sha256']}")
    output = BytesIO()
    doc.save(output)
    return output.getvalue()


def _font() -> str:
    candidates = [
        (Path("C:/Windows/Fonts/msyh.ttc"), "msyh"),
        (Path("C:/Windows/Fonts/simsun.ttc"), "simsun"),
        (Path("/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc"), "noto"),
    ]
    for path, name in candidates:
        if path.exists():
            pdfmetrics.registerFont(TTFont(name, str(path), subfontIndex=0))
            return name
    raise RuntimeError("PDF 导出需要可用的中文 TrueType 字体")


def report_pdf(snapshot: dict[str, Any]) -> bytes:
    font = _font()
    styles = getSampleStyleSheet()
    title = ParagraphStyle("TitleCN", parent=styles["Title"], fontName=font, fontSize=20, leading=28)
    heading = ParagraphStyle("HeadingCN", parent=styles["Heading2"], fontName=font, fontSize=14, leading=21, textColor=colors.HexColor("#002fa7"), spaceBefore=16)
    body = ParagraphStyle("BodyCN", parent=styles["BodyText"], fontName=font, fontSize=9, leading=15, alignment=TA_LEFT, splitLongWords=True)
    small = ParagraphStyle("SmallCN", parent=body, fontSize=7.5, leading=12, textColor=colors.HexColor("#59616b"))
    story = [Paragraph("GEO 免费诊断报告", title), Spacer(1, 5 * mm)]
    subject = snapshot["subject"]
    story.append(Paragraph(f"{subject['brand']} · {subject['website_url']} · {subject['industry_label']}", body))
    story.append(Paragraph(f"run_id: {snapshot['run_id']} · 状态: {snapshot['status']} · 完成: {display(snapshot.get('finished_at'))}", small))
    website = snapshot.get("website")
    story.append(Paragraph("官网技术就绪度", heading))
    if website:
        story.append(Paragraph(f"评分: {display(website.get('score'))} · 等级: {display(website.get('grade'))} · 通过: {display(website.get('checks_passed'))}/{display(website.get('checks_run'))}", body))
        for index, item in enumerate(website.get("recommendations") or [], 1):
            story.append(Paragraph(f"{index}. {_report_xml_escape(item['title'])}", heading))
            story.append(Paragraph(f"责任角色：{_report_xml_escape(item['owner'])}<br/>{_report_xml_escape(item['action'])}", body))
            if item.get("evidence"):
                story.append(Paragraph(f"证据：{_report_xml_escape(item['evidence'])}", small))
    else:
        story.append(Paragraph("本次未执行官网体检。", body))
    story.append(Paragraph("品牌双问观察", heading))
    for answer in snapshot.get("brand_observation") or []:
        story.append(Paragraph(GROUPS.get(answer["question_group"], answer["question_group"]), heading))
        story.append(Paragraph(f"问题：{_report_xml_escape(answer['question_text'])}", body))
        story.append(Paragraph(STATUSES.get(answer["mention_status"], answer["mention_status"]), body))
        story.append(Paragraph(_report_xml_escape(answer.get("raw_output") or f"本次无有效回答（{answer.get('error_code') or 'unavailable'}），不等于未提及。"), body))
        story.append(Paragraph(f"{answer.get('provider')} / {answer.get('model')} · SHA-256: {display(answer.get('output_sha256'))}", small))
        story.append(Paragraph("实际工具轨迹：" + (_report_xml_escape(json.dumps(answer["tool_trace"], ensure_ascii=False)) if answer["tool_trace"] else "本次未返回联网工具轨迹。"), small))
        for citation in answer.get("citations") or []:
            story.append(Paragraph(f"引用：{_report_xml_escape(citation.get('title') or citation['url'])}<br/>{_report_xml_escape(citation['url'])}", small))
        story.append(Spacer(1, 4 * mm))
    if not snapshot.get("brand_observation"):
        story.append(Paragraph("本次未执行真实品牌观察，未生成模拟回答。", body))
    story.append(Paragraph("边界说明", heading))
    for item in snapshot.get("limitations") or []:
        story.append(Paragraph("• " + item, body))
    story.append(Paragraph(f"问题集版本：{snapshot['question_set_version']} · 指纹：{snapshot.get('question_set_fingerprint')}<br/>快照 SHA-256：{snapshot['snapshot_sha256']}", small))
    output = BytesIO()
    SimpleDocTemplate(output, pagesize=A4, leftMargin=18 * mm, rightMargin=18 * mm,
                      topMargin=18 * mm, bottomMargin=18 * mm, title="GEO 免费诊断报告").build(story)
    return output.getvalue()
