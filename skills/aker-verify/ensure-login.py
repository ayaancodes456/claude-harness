"""Make or repair the aker-verify agent login on one local backend.

Run it through `node aker-stack.mjs ensure-login <container>`, which passes
AKER_LOGIN_EMAIL and AKER_LOGIN_PASSWORD from LOGINS.md. It changes only the
account named by AKER_LOGIN_EMAIL.
"""
import os

from app.core.security import get_password_hash, verify_password
from app.db.session import SessionLocal
from app.models.user import User

email = os.environ["AKER_LOGIN_EMAIL"].strip().lower()
password = os.environ["AKER_LOGIN_PASSWORD"]
wanted = {"status": "approved", "is_active": True, "is_superuser": True}

db = SessionLocal()
user = db.query(User).filter(User.email == email).first()
created = user is None
if created:
    user = User(email=email, username=email.split("@")[0], full_name="Verify Agent")
    db.add(user)

changed = created
for key, value in wanted.items():
    if getattr(user, key) != value:
        setattr(user, key, value)
        changed = True
if not verify_password(password, user.hashed_password):
    user.hashed_password = get_password_hash(password)
    changed = True
db.commit()

state = "created" if created else ("repaired" if changed else "unchanged")
print(f"{state}: {email} (approved superuser) in schema {os.environ.get('MYSQL_DATABASE', '?')}")
