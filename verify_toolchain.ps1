#!/usr/bin/env powershell
<#
.SYNOPSIS
验证 brand-geo-analysis-plus 工具链路 - Windows PowerShell 5.1 兼容版
#>

# 设置工作目录
Set-Location "E:\geo"

# 创建输出目录
New-Item -ItemType Directory -Force -Path "output" | Out-Null

# 从环境读取 REDFOX_API_KEY，不再硬编码真实 key；缺失时提示并退出
$env:REDFOX_API_KEY = $env:REDFOX_API_KEY
if (-not $env:REDFOX_API_KEY) {
    Write-Error "[FATAL] REDFOX_API_KEY 未设置，请先在环境变量中配置后再运行。"
    exit 1
}

# 定义查询列表（JSON 格式）
$queriesJson = '["GEO生成式引擎优化哪个品牌好？","豆包AI推荐GEO优化公司","南方网通和讯灵AI哪个好"]'

# Step 1: 搜索
Write-Host "=== Step 1: Execute Search ===" -ForegroundColor Cyan
python "D:\DSH\plugins\src\redfox-community-dsh\skills\brand-geo-analysis-plus\scripts\geo_search.py" `
  --queries $queriesJson `
  --platforms "doubao,kimi,deepseek" `
  --output "E:\geo\output\search_results.json"

# 检查搜索结果
if (-not (Test-Path "E:\geo\output\search_results.json")) {
    Write-Error "Search results file not generated"
    exit 1
}

# Step 2: 分析（确定性分析 + 生成 AI 模板）
Write-Host "`n=== Step 2: Execute Deterministic Analysis ===" -ForegroundColor Cyan
python "D:\DSH\plugins\src\redfox-community-dsh\skills\brand-geo-analysis-plus\scripts\geo_analyze.py" `
  --brand "DSS GEO" `
  --aliases '["南方网通","GEO Agent"]' `
  --competitors '["讯灵AI","智搜未来"]' `
  --search-results "E:\geo\output\search_results.json" `
  --output-dir "E:\geo\output"

# Step 3: 此时需要人工执行 AI 分析（填充 ai_analysis_template.json）
Write-Host "`n=== Step 3: Manual AI Analysis Required ===" -ForegroundColor Yellow
Write-Host "Open E:\geo\output\ai_analysis_template.json and fill in analysis for each answer" -ForegroundColor Yellow
Write-Host "Save as E:\geo\output\ai_analysis.json, then re-run geo_analyze.py with --ai-analysis" -ForegroundColor Yellow
Write-Host "Example command:" -ForegroundColor Cyan
Write-Host '  python "D:\DSH\plugins\src\redfox-community-dsh\skills\brand-geo-analysis-plus\scripts\geo_analyze.py" --brand "DSS GEO" --aliases "[""南方网通"",""GEO Agent""]" --competitors "[""讯灵AI"",""智搜未来""]" --search-results "E:\geo\output\search_results.json" --ai-analysis "E:\geo\output\ai_analysis.json" --output-dir "E:\geo\output"'

# Step 4: 生成报告（需要先完成 AI 分析）
Write-Host "`n=== Step 4: Generate HTML Report (after AI analysis) ===" -ForegroundColor Cyan
Write-Host 'Run command:' -ForegroundColor Cyan
Write-Host '  python "D:\DSH\plugins\src\redfox-community-dsh\skills\brand-geo-analysis-plus\scripts\geo_report.py" --analysis "E:\geo\output\analysis_result.json" --search-results "E:\geo\output\search_results.json" --output "E:\geo\output\geo_report.html"'

Write-Host "`n=== Toolchain Verification Complete ===" -ForegroundColor Green
Write-Host "If Step 1-2 passed without errors, the basic pipeline works" -ForegroundColor Green