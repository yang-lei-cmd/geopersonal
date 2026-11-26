import os
from pathlib import Path

TOOLS_DIR = Path(__file__).resolve().parents[2] / ".tools"
os.environ["UV_CACHE_DIR"] = str(TOOLS_DIR / "uv-cache")
os.environ["UV_PYTHON_INSTALL_DIR"] = str(TOOLS_DIR / "python")
os.environ["UV_PYTHON_BIN_DIR"] = str(TOOLS_DIR / "python-bin")
os.environ["TMP"] = str(TOOLS_DIR / "tmp")
os.environ["TEMP"] = str(TOOLS_DIR / "tmp")
(TOOLS_DIR / "tmp").mkdir(parents=True, exist_ok=True)

from app.run import main  # noqa: E402

main()
