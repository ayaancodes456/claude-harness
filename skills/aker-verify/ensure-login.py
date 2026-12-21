import os
import sys

from app.core.security import get_password_hash, verify_password
from app.db.session import SessionLocal
from app.models.user import User

email = os.environ["AKER_LOGIN_EMAIL"].strip().lower()
password = os.environ["AKER_LOGIN_PASSWORD"]
name = "Verify Agent"
wanted = {"status": "approved", "is_active": True, "is_superuser": True}

db = SessionLocal()
user = db.query(User).filter(User.email == email).first()
if user is not None and user.full_name != name:
    sys.exit(f"refusing: {email} exists and is not named {name!r}, so aker-verify did not make it")
created = user is None
if created:
    user = User(email=email, username=email.split("@")[0], full_name=name)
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
