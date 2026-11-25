"""Backward-compatible launcher. The production routes live in app.py."""
from app import app

if __name__ == "__main__":
    import uvicorn
    from audit_config import HOST, PORT
    uvicorn.run(app, host=HOST, port=PORT, workers=1)
