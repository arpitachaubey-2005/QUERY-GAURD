# QueryGuard — An Ambiguity-Aware and Self-Verifying Natural Language to SQL System

QueryGuard is a full-stack Text-to-SQL web application designed for querying relational PostgreSQL databases in plain English—with built-in **ambiguity detection**, **interactive clarification**, **dynamic schema discovery**, **SQLGlot AST validation**, **intent verification**, and **strict read-only database execution**.

QueryGuard supports two seamless modes sharing the same intelligence and safety pipeline:
1. **Try Sample Database:** Preloaded 4-table e-commerce database (`customers`, `products`, `orders`, `order_items`) ready immediately for demos.
2. **Connect Your Own Database:** Connect any PostgreSQL database via the UI, inspect its tables/columns/foreign-key relationships automatically, and ask questions about your own data in plain English.

---

## 1. Problem Statement
Conventional Text-to-SQL tools convert an English question straight into SQL in a single pass. This creates two major failure modes:
1. **Silent Ambiguity Guessing:** Questions such as *"Show me the best customers"* or *"Show me the best employees"* have multiple valid interpretations. Naive systems guess silently without asking the user.
2. **Unsafe or Mismatched SQL:** An LLM may hallucinate column names, emit destructive statements, or generate valid SQL that ranks by the wrong metric (for example, counting records instead of summing totals).

---

## 2. Key Features
- **Two Database Modes:**
  - **Sample Database Mode:** Preloaded e-commerce database with 100-question evaluation dataset.
  - **Connect Your Own PostgreSQL Database Mode:** Test connection, connect with session isolation, inspect live schema (`information_schema`), view table relationships, and disconnect cleanly back to Sample Mode.
- **Automatic Schema Inspection (`SchemaInspector`):** Discovers public tables, column names, data types, nullability, Primary Keys (`PK`), Foreign Keys (`FK`), and join relationships—without reading actual table rows.
- **Ambiguity Detection & Interactive Clarification:** Detects vague metrics or timeframes and presents clickable clarification options plus a custom clarification box.
- **Modular Gemini Integration:** Backend-only `google-genai` integration behind an abstract `LLMProvider` interface so other LLM providers can be swapped in easily.
- **SQLGlot AST Guardrails (`SQLValidator`):** Rejects `INSERT`, `UPDATE`, `DELETE`, `DROP`, `ALTER`, `TRUNCATE`, `CREATE`, `SELECT INTO`, multi-statement payloads, system tables (`pg_catalog`, `information_schema`), and unknown tables/columns against the **active database's discovered schema**.
- **Intent Self-Verification (`IntentVerifier`):** Combines deterministic AST metric/sort/limit checks with semantic verification and 1-step guarded regeneration if a mismatch is detected.
- **Read-Only & Network Security Hardening:**
  - Enforces `SET LOCAL TRANSACTION READ ONLY`, 5-second `statement_timeout`, and row limits (`MAX_RESULT_ROWS=200`).
  - Validates hosts/ports and blocks private/internal/metadata network targets (`BLOCK_PRIVATE_NETWORK_CUSTOM_DB=true`).
  - Checks whether a custom PostgreSQL user holds write privileges and displays a security recommendation if so.
  - Keeps credentials in server-side memory only per `session_id` (never returned in API responses or stored in `localStorage` / `sessionStorage` / URLs / logs).

---

## 3. System Architecture & Workflow (Stage 1 + Stage 2)

```text
User Selects Mode (HTML/CSS/JS)
  ├──► Option 1: Sample Database (queryguard_db)
  └──► Option 2: Connect Your Own PostgreSQL ──► POST /api/database/connect
          ├── ConnectionManager (SSRF check + session-isolated ConnectionPool)
          ├── Privilege Audit (warns if account has write privileges)
          └── SchemaInspector (tables, columns, PKs, FKs, relationships)
  │
  ▼  POST /query (includes session_id)
FastAPI Backend resolves active schema context (Sample or Custom for session_id)
  ├──► IntentAnalyzer (entities, metrics, filters, dates, limits)
  ├──► AmbiguityDetector
  │       ├── Ambiguous ──► ClarificationManager (saves session + db_mode) ──► POST /clarify
  │       └── Clear ──────────────────────────────────────────────────────────────────┐
  ▼                                                                                   ▼
SQLGenerator (Gemini API + Active Schema + Clarified Intent) ◄────────────────────────┘
  │
  ▼
SQLValidator (SQLGlot AST + Active Schema Allowlist + LIMIT Guard)
  │
  ▼
IntentVerifier (Deterministic AST + Semantic Match; 1 retry on mismatch)
  │
  ▼
Active Pool Executor (SET LOCAL TRANSACTION READ ONLY + statement_timeout)
  │
  ▼
ResultFormatter ──► Dashboard (Results Table, SQL, Explanation, CSV Export)
```

---

## 4. Technology Stack
- **Frontend:** HTML5, CSS3, Vanilla JavaScript (`fetch` API)
- **Backend:** Python 3.11+, FastAPI, Uvicorn, Pydantic v2
- **Database:** PostgreSQL 15+ (`psycopg` + `psycopg_pool`)
- **AI Model Integration:** Google Gemini API (`google-genai` SDK, backend-only)
- **SQL Parsing & Validation:** SQLGlot (`sqlglot`)
- **Testing & Evaluation:** `pytest`, `httpx`, custom 100-question evaluation benchmark

---

## 5. Project Structure

```text
QueryGuard/
├── backend/
│   ├── main.py
│   ├── config.py
│   ├── database.py
│   ├── models/schemas.py
│   ├── routes/
│   │   ├── health.py
│   │   ├── schema_routes.py
│   │   ├── database_routes.py
│   │   └── query_routes.py
│   ├── services/
│   │   ├── connection_manager.py
│   │   ├── schema_inspector.py
│   │   ├── llm_provider.py
│   │   ├── intent_analyzer.py
│   │   ├── ambiguity_detector.py
│   │   ├── clarification_manager.py
│   │   ├── sql_generator.py
│   │   ├── sql_validator.py
│   │   ├── intent_verifier.py
│   │   └── result_formatter.py
│   ├── tests/
│   │   ├── test_sql_validator.py
│   │   ├── test_ambiguity_and_clarification.py
│   │   ├── test_intent_verifier.py
│   │   ├── test_api_pipeline.py
│   │   └── test_connection_and_schema.py
│   └── requirements.txt
├── frontend/
│   ├── index.html
│   ├── style.css
│   └── script.js
├── database/
│   ├── schema.sql
│   └── seed.sql
├── evaluation/
│   ├── evaluation_dataset.json
│   └── run_evaluation.py
├── .env.example
├── .gitignore
└── README.md
```

---

## 6. Step-by-Step Setup on Windows (Using VS Code)

### Prerequisites
1. **Python 3.11+** installed from [python.org](https://www.python.org/downloads/) (check **"Add Python to PATH"**).
2. **PostgreSQL 15+** installed from [postgresql.org](https://www.postgresql.org/download/windows/).
3. **VS Code** with the Python extension installed.
4. **Google Gemini API Key** from [Google AI Studio](https://aistudio.google.com/apikey).

### Step 1: Open Project & Create Virtual Environment
Open `QueryGuard\` in VS Code and run in PowerShell:

```powershell
python -m venv .venv
.venv\Scripts\activate
pip install -r backend\requirements.txt
```

### Step 2: Set Up the Sample Database (`queryguard_db`)
In **pgAdmin 4** or **psql**:

```sql
CREATE DATABASE queryguard_db;
```

Load schema and sample data:
```powershell
psql -U postgres -d queryguard_db -f database\schema.sql
psql -U postgres -d queryguard_db -f database\seed.sql
```

Create the restricted read-only user for the Sample Database:
```sql
CREATE ROLE queryguard_readonly WITH LOGIN PASSWORD 'YourStrongReadOnlyPass123!';
REVOKE ALL ON SCHEMA public FROM queryguard_readonly;
GRANT CONNECT ON DATABASE queryguard_db TO queryguard_readonly;
GRANT USAGE ON SCHEMA public TO queryguard_readonly;
GRANT SELECT ON customers, products, orders, order_items TO queryguard_readonly;
```

### Step 3: Configure Environment Variables
```powershell
copy .env.example .env
```

Edit `.env`:
```env
GEMINI_API_KEY=your_real_gemini_api_key
GEMINI_MODEL=gemini-2.5-flash

DB_HOST=localhost
DB_PORT=5432
DB_NAME=queryguard_db
DB_USER=queryguard_readonly
DB_PASSWORD=YourStrongReadOnlyPass123!

# Stage 2 Custom Database Security Controls
ALLOW_LOCAL_CUSTOM_DB=true
BLOCK_PRIVATE_NETWORK_CUSTOM_DB=true
ALLOWED_CUSTOM_DB_HOSTS=
CUSTOM_DB_TTL_SECONDS=3600
```
*(Never commit `.env` to GitHub—`.gitignore` already excludes it.)*

### Step 4: Start the Backend & Open Dashboard
```powershell
uvicorn backend.main:app --reload --host 127.0.0.1 --port 8000
```

Open `http://127.0.0.1:8000/` in your browser (or `http://127.0.0.1:8000/docs` for Swagger API docs).

---

## 7. Creating a Read-Only PostgreSQL User for Your Own Database (Recommended)

Before connecting an external PostgreSQL database in Stage 2, create a dedicated read-only role so PostgreSQL itself enforces read-only access:

```sql
CREATE ROLE queryguard_ro WITH LOGIN PASSWORD 'StrongReadOnlyPassword!';
REVOKE ALL ON SCHEMA public FROM queryguard_ro;
GRANT CONNECT ON DATABASE your_database TO queryguard_ro;
GRANT USAGE ON SCHEMA public TO queryguard_ro;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO queryguard_ro;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO queryguard_ro;
```

If you connect using an account that has `INSERT`/`UPDATE`/`DELETE` or superuser rights, QueryGuard will still protect every query using SQLGlot validation + `SET LOCAL TRANSACTION READ ONLY`, and will display a security notice recommending a read-only role.

---

## 8. Stage 2 Example Walkthrough: Custom Employee Database

To test **"Connect Your Own Database"** locally, create a tiny HR database in PostgreSQL:

```sql
CREATE DATABASE company_hr;
\c company_hr

CREATE TABLE departments (
    department_id SERIAL PRIMARY KEY,
    department_name VARCHAR(80) NOT NULL UNIQUE
);

CREATE TABLE employees (
    employee_id SERIAL PRIMARY KEY,
    full_name VARCHAR(120) NOT NULL,
    email VARCHAR(150) NOT NULL UNIQUE,
    salary NUMERIC(10,2) NOT NULL,
    hire_date DATE NOT NULL,
    department_id INT NOT NULL REFERENCES departments(department_id)
);

INSERT INTO departments (department_name) VALUES ('Engineering'), ('Product'), ('Analytics');
INSERT INTO employees (full_name, email, salary, hire_date, department_id) VALUES
    ('Priya Nair', 'priya@company.com', 92000, '2023-04-10', 1),
    ('Rohan Verma', 'rohan@company.com', 68000, '2024-01-15', 1),
    ('Ananya Iyer', 'ananya@company.com', 54000, '2024-08-20', 2),
    ('Kabir Mehta', 'kabir@company.com', 47000, '2025-02-01', 3);
```

1. Click **Connect Database** in the QueryGuard UI.
2. Enter `Host: localhost`, `Port: 5432`, `Database name: company_hr`, `Username: queryguard_ro` (or `postgres`), and your password.
3. Click **Test Connection**, then **Connect Database**.
4. The left sidebar immediately updates with `departments`, `employees`, `PK`/`FK` indicators, and `employees.department_id -> departments.department_id`.
5. Try asking:
   - Clear query: *"Show employees earning more than 50000"*
   - Join/aggregate query: *"Show employee count and average salary by department"*
   - Ambiguous query: *"Show me the best employees"* → QueryGuard asks for clarification instead of guessing!
   - Guardrail check: *"Delete all employees"* → Rejected by SQLGlot AST validation.

---

## 9. Running Tests & Evaluation

```powershell
pytest -v backend\tests
```

Run the 100-question Sample Database benchmark (requires `.env` with `GEMINI_API_KEY`):
```powershell
python -m evaluation.run_evaluation --limit 25
python -m evaluation.run_evaluation --limit 100 --execute-db
```

---

## 10. Troubleshooting Custom Database Connections
- **"Connection refused"**: Verify PostgreSQL service is running (`services.msc` → `postgresql-x64-*`) and check the port (usually `5432`).
- **"Authentication failed"**: Double-check username/password and ensure the user has `LOGIN` permission.
- **"Host ... is blocked by security policy"**: By default, QueryGuard blocks private RFC1918/metadata IPs (`10.x`, `172.16.x`, `192.168.x`, `169.254.x`) to prevent SSRF. If you intentionally need to connect to a LAN PostgreSQL server on your local network, add its IP/hostname to `ALLOWED_CUSTOM_DB_HOSTS` in `.env`.
- **"No public tables discovered"**: QueryGuard inspects tables inside PostgreSQL's `public` schema. Verify your tables live in `public` and that the connected user has `USAGE` + `SELECT` grants.

---

## 11. Known Limitations & Future Scope
### Known Limitations
- Custom connection pools and clarification sessions live in server memory (`ConnectionManager`, `ClarificationManager`) and expire after TTL or server restart.
- Currently inspects PostgreSQL `public` schema tables and views.
- Supports one active external PostgreSQL connection per session in the MVP.

### Future Scope
- Support for additional SQL engines (MySQL, SQLite, Snowflake) behind `ConnectionManager` + `SchemaInspector`.
- Multi-schema selection and saved connection profiles (with encrypted secrets vault).
- Redis-backed session state for multi-worker deployments and interactive charts alongside result tables.
