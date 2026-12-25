import json
import os
import sys
from pathlib import Path


def save_environments():
    settings = {
        "app": os.environ.keys(),
        "minio": ("PATH", "MINIO_ROOT_USER", "MINIO_ROOT_PASSWORD"),
        "worker": (
            "PATH", "NODE_ENV", "TZ", "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "SSL_CERT_DIR",
            "WEB_ORIGIN", "NEXTAUTH_URL", "DATABASE_URL", "REDIS_URL", "REDIS_HOST", "REDIS_PORT",
            "REDIS_PASSWORD", "EMAIL_FROM", "SMTP_HOST", "SMTP_PORT", "SMTP_SECURE",
            "SMTP_USER", "SMTP_PASSWORD", "EMAIL_SETTINGS_ENCRYPTION_KEY",
            "WEBHOOK_ENDPOINT_ENCRYPTION_KEY",
        ),
    }
    for program, keys in settings.items():
        path = Path(f"/run/parcelis/{program}.env.json")
        environment = {key: os.environ[key] for key in keys if key in os.environ}
        path.write_text(json.dumps(environment))


if sys.argv[1:] == ["save"]:
    save_environments()
else:
    program, *command = sys.argv[1:]
    path = Path(f"/run/parcelis/{program}.env.json")
    environment = json.loads(path.read_text())
    environment.update(os.environ)
    os.execvpe(command[0], command, environment)
