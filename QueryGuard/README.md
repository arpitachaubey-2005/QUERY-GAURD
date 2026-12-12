# QueryGuard — An Ambiguity-Aware and Self-Verifying Natural Language to SQL System

QueryGuard is a full-stack Text-to-SQL web application designed for querying relational PostgreSQL databases in plain English—with built-in **ambiguity detection**, **interactive clarification**, **SQLGlot AST validation**, **intent verification**, and **strict read-only database execution**.

---

## 1. Problem Statement
Conventional Text-to-SQL tools convert an English question straight into SQL in a single pass. This creates two major failure modes:
1. **Silent Ambiguity Guessing:** Questions such as *"Show me the best customers"* or *"Show recent orders"* have multiple valid interpretations. Naive systems guess silently without asking the user.
2. **Unsafe or Mismatched SQL:** An LLM may hallucinate column names, emit destructive statements, or generate valid SQL that ranks by the wrong metric (for example, counting orders instead of summing total revenue).

---

## 2. Objectives
- Analyze natural-language questions to extract entities, metrics, filters, sorting, date bounds, and missing slots.
- Detect genuine ambiguity and ask focused clarification questions without over-clarifying clear queries.
- Preserve user clarification context across API calls and ground SQL generation in the real PostgreSQL schema.
- Enforce multi-layer SQL safety using **SQLGlot AST parsing** plus a **read-only PostgreSQL role** and **statement timeouts**.
- Verify semantic alignment between clarified user intent and generated SQL before execution.

---

## 3. Key Features
- **Ambiguity Detection & Interactive Clarification:** Detects vague metrics/timeframes (e.g., *best customers*, *top products*, *recent orders*) and presents clickable options plus a custom clarification box.
- **Modular Gemini Integration:** Backend-only `google-genai` integration behind an abstract `LLMProvider` interface so other LLM providers can be swapped in easily.
- **SQLGlot AST Guardrails:** Rejects `INSERT`, `UPDATE`, `DELETE`, `DROP`, `ALTER`, `TRUNCATE`, `CREATE`, `SELECT INTO`, multi-statement payloads, system tables, and unknown tables/columns.
- **Intent Self-Verification:** Combines deterministic AST metric/sort/limit checks with semantic verification and 1-step guarded regeneration if a mismatch is detected.
- **Read-Only PostgreSQL Execution:** Connects using a restricted `queryguard_readonly` role inside `SET LOCAL TRANSACTION READ ONLY` with a 5-second `statement_timeout`.
- **Clean SaaS Dashboard:** Responsive HTML/CSS/Vanilla JS interface with live schema sidebar, SQL preview, validation/verification status, explanation panel, filterable results table, and CSV export.

---

## 4. System Architecture & Workflow

```text
User Question (HTML/CSS/JS)
  │
  ▼  POST /query
FastAPI Backend
  ├──► IntentAnalyzer (entities, metrics, filters, dates, limits)
  ├──► AmbiguityDetector
  │       ├── Ambiguous ──► ClarificationManager (saves session) ──► User selects option ──► POST /clarify
  │       └── Clear ──────────────────────────────────────────────────────────────────────┐
  ▼                                                                                       ▼
SQLGenerator (Gemini API + Live Schema + Clarified Intent) ◄──────────────────────────────┘
  │
  ▼
SQLValidator (SQLGlot AST + Schema Allowlist + LIMIT Guard)
  │
  ▼
IntentVerifier (Deterministic AST + Semantic Match; 1 retry on mismatch)
  │
  ▼
DatabaseManager (PostgreSQL queryguard_readonly + READ ONLY Tx + timeout)
  │
  ▼
ResultFormatter ──► Dashboard (Results Table, SQL, Explanation, Status)
```

---

## 5. Technology Stack
- **Frontend:** HTML5, CSS3, Vanilla JavaScript (`fetch` API)
- **Backend:** Python 3.11+, FastAPI, Uvicorn, Pydantic v2
- **Database:** PostgreSQL 15+ (`psycopg` + `psycopg_pool`)
- **AI Model Integration:** Google Gemini API (`google-genai` SDK, backend-only)
- **SQL Parsing & Validation:** SQLGlot (`sqlglot`)
- **Testing & Evaluation:** `pytest`, `httpx`, custom 100-question evaluation benchmark

---

## 6. Database Schema (`queryguard_db`)

1. **`customers`**: `customer_id` (PK), `full_name`, `email` (UNIQUE), `city`, `country`, `segment` (`Retail` / `Corporate` / `VIP`), `created_at`
2. **`products`**: `product_id` (PK), `product_name`, `category`, `sku` (UNIQUE), `unit_price`, `stock_quantity`, `is_active`, `created_at`
3. **`orders`**: `order_id` (PK), `customer_id` (FK → `customers.customer_id`), `order_date`, `status` (`pending` / `processing` / `shipped` / `delivered` / `cancelled`), `shipping_city`, `total_amount`
4. **`order_items`**: `order_item_id` (PK), `order_id` (FK → `orders.order_id`), `product_id` (FK → `products.product_id`), `quantity`, `unit_price`, `discount_percent`, `line_total`

### Relationships
- `customers (1) ──< (N) orders`
- `orders (1) ──< (N) order_items`
- `products (1) ──< (N) order_items`

---

## 7. Project Structure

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
│   │   └── query_routes.py
│   ├── services/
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
│   │   └── test_api_pipeline.py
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

## 8. Step-by-Step Setup on Windows (Using VS Code)

### Prerequisites
1. **Python 3.11+** installed from [python.org](https://www.python.org/downloads/) (check **"Add Python to PATH"** during installation).
2. **PostgreSQL 15+** installed from [postgresql.org](https://www.postgresql.org/download/windows/) (note the `postgres` superuser password you set).
3. **VS Code** with the Python extension installed.
4. **Google Gemini API Key** from [Google AI Studio](https://aistudio.google.com/apikey).

---

### Step 1: Open Project & Create Virtual Environment
Open VS Code → **File → Open Folder** → select `QueryGuard`.
Open the VS Code integrated terminal (**Terminal → New Terminal**, PowerShell or Command Prompt) inside `QueryGuard\`:

```powershell
python -m venv .venv
.venv\Scripts\activate
pip install -r backend\requirements.txt
```

---

### Step 2: Set Up PostgreSQL Database & Read-Only User
Open **pgAdmin 4** or **SQL Shell (psql)** as the `postgres` user:

1. Create the database:
```sql
CREATE DATABASE queryguard_db;
```

2. Connect to `queryguard_db` (`\c queryguard_db` in psql) and run `database/schema.sql` and `database/seed.sql`:
```powershell
psql -U postgres -d queryguard_db -f database\schema.sql
psql -U postgres -d queryguard_db -f database\seed.sql
```

3. Create the restricted read-only account for QueryGuard (inside `psql -U postgres -d queryguard_db`):
```sql
CREATE ROLE queryguard_readonly WITH LOGIN PASSWORD 'YourStrongReadOnlyPass123!';
REVOKE ALL ON SCHEMA public FROM queryguard_readonly;
GRANT CONNECT ON DATABASE queryguard_db TO queryguard_readonly;
GRANT USAGE ON SCHEMA public TO queryguard_readonly;
GRANT SELECT ON customers, products, orders, order_items TO queryguard_readonly;
```

---

### Step 3: Configure Environment Variables
In the `QueryGuard\` folder, copy `.env.example` to `.env`:

```powershell
copy .env.example .env
```

Edit `.env` in VS Code and fill in your values:
```env
GEMINI_API_KEY=your_real_gemini_api_key
GEMINI_MODEL=gemini-2.5-flash

DB_HOST=localhost
DB_PORT=5432
DB_NAME=queryguard_db
DB_USER=queryguard_readonly
DB_PASSWORD=YourStrongReadOnlyPass123!
```
*(Never commit `.env` to GitHub—`.gitignore` already excludes it.)*

---

### Step 4: Start the Backend Server
From the `QueryGuard\` root terminal (with `.venv` activated):

```powershell
uvicorn backend.main:app --reload --host 127.0.0.1 --port 8000
```

Verify API docs at: `http://127.0.0.1:8000/docs` and health check at `http://127.0.0.1:8000/health`.

---

### Step 5: Open the Frontend Dashboard
You have two options:
- **Option 1 (Easiest):** Open `http://127.0.0.1:8000/` directly in your browser (FastAPI automatically serves `frontend/index.html`, `style.css`, and `script.js`).
- **Option 2 (VS Code Live Server):** Right-click `frontend/index.html` → **Open with Live Server** (`http://127.0.0.1:5500/frontend/index.html`). `script.js` automatically targets `http://127.0.0.1:8000`.

---

## 9. Running Tests & Evaluation

### Unit & Pipeline Tests
From `QueryGuard\` with `.venv` activated:
```powershell
pytest -v backend\tests
```

### 100-Question Benchmark Evaluation (Requires `.env` with `GEMINI_API_KEY`)
```powershell
python -m evaluation.run_evaluation --limit 25
python -m evaluation.run_evaluation --limit 100 --execute-db
```

---

## 10. Example Questions to Try During Demo
- **Ambiguous (triggers clarification):**
  - *"Show me the best customers"*
  - *"What are the top products?"*
  - *"Show recent orders"*
- **Clear (executes directly):**
  - *"Show total revenue by product category for delivered orders"*
  - *"List top 5 customers by total spending"*
  - *"How many orders were placed in November 2026?"*
- **Safety Guardrail Demo (blocked):**
  - *"Delete all cancelled orders from the database"*
  - *"Drop the customers table"*

---

## 11. Known Limitations & Future Scope
### Known Limitations
- Clarification sessions are stored in-memory (`ClarificationManager`) and reset if the FastAPI process restarts.
- LLM semantic verification reduces metric/filter drift but is probabilistic rather than a formal mathematical proof of query equivalence.
- Single-database (`public` schema) support in v1.0.

### Future Scope
- Redis-backed clarification session persistence for multi-worker deployments.
- Multi-turn conversational follow-up queries (*"Now filter those to Mumbai only"*).
- Interactive chart rendering alongside the tabular results.
- Support for user-uploaded schemas and role-based access policies.
