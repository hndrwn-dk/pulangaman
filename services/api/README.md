# PulangAman API

Phase 0 Node.js + Express foundation.

## Setup

```bash
cp .env.example .env
# Start Postgres + Redis (from repo root)
docker compose up -d
npm install
npm run migrate
npm run dev
```

Health: `GET /health`  
WebSocket: `ws://localhost:3000/ws?token=<firebase-or-dev-token>`

Local auth stub (no Firebase): use `Authorization: Bearer dev:<firebaseUid>`.

## School admins

The `school_admin` role is granted by an operator, not through the API. After the
person has signed in once, run this against the database:

```sql
INSERT INTO user_roles (user_id, role)
SELECT id, 'school_admin' FROM users WHERE firebase_uid = '<firebase-uid>'
ON CONFLICT DO NOTHING;
```

They can then create schools and ask to add children to the roster. A child's
primary parent approves each request in the app (More > School); until then the
school sees nothing. Requests lapse after 14 days. `scripts/regression.sh`
grants the role to its test admin when `DATABASE_URL` is set and `psql` is installed.
