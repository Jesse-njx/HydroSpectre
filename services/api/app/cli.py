"""Management commands: python -m app.cli {migrate|seed|reset|openapi PATH}."""
from __future__ import annotations

import json
import sys
from pathlib import Path


def main(argv: list[str]) -> int:
    cmd = argv[1] if len(argv) > 1 else ""
    if cmd == "migrate":
        from alembic import command
        from alembic.config import Config

        cfg = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
        command.upgrade(cfg, "head")
        return 0
    if cmd in ("seed", "reset"):
        from .db import SessionLocal, init_engine
        from .services.seed import reset_demo, seed_all

        init_engine()
        with SessionLocal() as db:
            out = seed_all(db) if cmd == "seed" else reset_demo(db)
        print(json.dumps(out))
        return 0
    if cmd == "openapi":
        from .main import create_app

        Path(argv[2]).write_text(json.dumps(create_app(run_startup=False).openapi(), indent=1))
        return 0
    print(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv))
