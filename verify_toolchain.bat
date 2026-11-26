@echo off
REM 验证 brand-geo-analysis-plus 工具链路 - Windows CMD 兼容版

REM 设置工作目录
cd /d E:\geo

REM 创建输出目录
mkdir output 2>nul

REM 从环境读取 REDFOX_API_KEY，不再硬编码真实 KEY；缺失时提示并退出
set REDFOX_API_KEY=%REDFOX_API_KEY%
if "%REDFOX_API_KEY%"=="" (
    echo [FATAL] REDFOX_API_KEY 未设置，请先在环境变量中配置后再运行。
    exit /b 1
)

REM 定义查询列表（JSON 格式）
set QUERIES_JSON=["GEO生成式引擎优化哪个品牌好？","豆包AI推荐GEO优化公司","南方网通和讯灵AI哪个好"]

echo === Step 1: Execute Search ===
python "D:\DSH\plugins\src\redfox-community-dsh\skills\brand-geo-analysis-plus\scripts\geo_search.py" --queries %QUERIES_JSON% --platforms "doubao,kimi,deepseek" --output "E:\geo\output\search_results.json"

if not exist "E:\geo\output\search_results.json" (
    echo Error: Search results file not generated
    exit /b 1
)

echo.
echo === Step 2: Execute Deterministic Analysis ===
python "D:\DSH\plugins\src\redfox-community-dsh\skills\brand-geo-analysis-plus\scripts\geo_analyze.py" --brand "DSS GEO" --aliases '["南方网通","GEO Agent"]' --competitors '["讯灵AI","智搜未来"]' --search-results "E:\geo\output\search_results.json" --output-dir "E:\geo\output"

echo.
echo === Step 3: Manual AI Analysis Required ===
echo Open E:\geo\output\ai_analysis_template.json and fill in analysis for each answer
echo Save as E:\geo\output\ai_analysis.json, then re-run geo_analyze.py with --ai-analysis
echo Example command:
echo   python "D:\DSH\plugins\src\redfox-community-dsh\skills\brand-geo-analysis-plus\scripts\geo_analyze.py" --brand "DSS GEO" --aliases '["南方网通","GEO Agent"]' --competitors '["讯灵AI","智搜未来"]' --search-results "E:\geo\output\search_results.json" --ai-analysis "E:\geo\output\ai_analysis.json" --output-dir "E:\geo\output"

echo.
echo === Step 4: Generate HTML Report (after AI analysis) ===
echo Run command:
echo   python "D:\DSH\plugins\src\redfox-community-dsh\skills\brand-geo-analysis-plus\scripts\geo_report.py" --analysis "E:\geo\output\analysis_result.json" --search-results "E:\geo\output\search_results.json" --output "E:\geo\output\geo_report.html"

echo.
echo === Toolchain Verification Complete ===
echo If Step 1-2 passed without errors, the basic pipeline works