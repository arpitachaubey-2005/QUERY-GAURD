/**
 * QueryGuard Frontend Controller (Vanilla JavaScript)
 * Handles backend communication (/health, /schema, /query, /clarify),
 * interactive clarification flow, SQL preview, and results table rendering.
 */

(() => {
  "use strict";

  // Automatically detect whether served from FastAPI (port 8000) or VS Code Live Server (port 5500 / file://)
  const isFastApiOrigin =
    window.location.protocol.startsWith("http") &&
    (window.location.port === "8000" || window.location.port === "");
  const API_BASE = isFastApiOrigin ? "" : "http://127.0.0.1:8000";

  const state = {
    sessionId: null,
    clarificationId: null,
    columns: [],
    rows: [],
    generatedSql: "",
    isLoading: false,
  };

  // DOM References
  const el = {
    queryForm: document.getElementById("queryForm"),
    questionInput: document.getElementById("questionInput"),
    charCount: document.getElementById("charCount"),
    submitQueryBtn: document.getElementById("submitQueryBtn"),
    resetSessionBtn: document.getElementById("resetSessionBtn"),
    exampleButtons: document.getElementById("exampleButtons"),
    healthSummary: document.getElementById("healthSummary"),
    dbNameLabel: document.getElementById("dbNameLabel"),
    schemaList: document.getElementById("schemaList"),
    loadingSection: document.getElementById("loadingSection"),
    loadingTitle: document.getElementById("loadingTitle"),
    errorSection: document.getElementById("errorSection"),
    errorBadge: document.getElementById("errorBadge"),
    errorMeta: document.getElementById("errorMeta"),
    errorMessage: document.getElementById("errorMessage"),
    clarificationSection: document.getElementById("clarificationSection"),
    ambiguityReason: document.getElementById("ambiguityReason"),
    clarificationQuestion: document.getElementById("clarificationQuestion"),
    clarificationOptions: document.getElementById("clarificationOptions"),
    customClarifyForm: document.getElementById("customClarifyForm"),
    customClarifyInput: document.getElementById("customClarifyInput"),
    sqlPanel: document.getElementById("sql-panel"),
    questionSummaryMeta: document.getElementById("questionSummaryMeta"),
    validationBadge: document.getElementById("validationBadge"),
    verificationBadge: document.getElementById("verificationBadge"),
    copySqlBtn: document.getElementById("copySqlBtn"),
    sqlPreviewCode: document.getElementById("sqlPreviewCode"),
    interpretationText: document.getElementById("interpretationText"),
    explanationText: document.getElementById("explanationText"),
    verificationReasonText: document.getElementById("verificationReasonText"),
    resultsMeta: document.getElementById("resultsMeta"),
    resultsControls: document.getElementById("resultsControls"),
    tableFilterInput: document.getElementById("tableFilterInput"),
    exportCsvBtn: document.getElementById("exportCsvBtn"),
    emptyResultsState: document.getElementById("emptyResultsState"),
    tableWrapper: document.getElementById("tableWrapper"),
    resultsTableHead: document.getElementById("resultsTableHead"),
    resultsTableBody: document.getElementById("resultsTableBody"),
  };

  // -------------------------------------------------------------------------
  // Initialization
  // -------------------------------------------------------------------------

  function init() {
    bindEvents();
    updateCharCount();
    loadHealth();
    loadSchema();
  }

  function bindEvents() {
    el.questionInput.addEventListener("input", updateCharCount);

    el.queryForm.addEventListener("submit", (event) => {
      event.preventDefault();
      handleSubmitQuestion();
    });

    el.customClarifyForm.addEventListener("submit", (event) => {
      event.preventDefault();
      const customText = el.customClarifyInput.value.trim();
      if (!customText) {
        showError("Input Required", "Please enter a custom clarification or choose one of the options above.");
        return;
      }
      handleSubmitClarification({ custom_clarification: customText });
    });

    el.exampleButtons.addEventListener("click", (event) => {
      const btn = event.target.closest(".example-btn");
      if (!btn || state.isLoading) return;
      const question = btn.getAttribute("data-question") || "";
      el.questionInput.value = question;
      updateCharCount();
      handleSubmitQuestion();
    });

    el.resetSessionBtn.addEventListener("click", resetWorkspace);

    el.copySqlBtn.addEventListener("click", async () => {
      if (!state.generatedSql) return;
      try {
        await navigator.clipboard.writeText(state.generatedSql);
        el.copySqlBtn.textContent = "Copied";
        setTimeout(() => {
          el.copySqlBtn.textContent = "Copy SQL";
        }, 1500);
      } catch (_err) {
        el.copySqlBtn.textContent = "Copy failed";
      }
    });

    el.tableFilterInput.addEventListener("input", () => {
      renderRows(el.tableFilterInput.value.trim().toLowerCase());
    });

    el.exportCsvBtn.addEventListener("click", exportCsv);
  }

  function updateCharCount() {
    el.charCount.textContent = `${el.questionInput.value.length} / 600`;
  }

  function resetWorkspace() {
    state.sessionId = null;
    state.clarificationId = null;
    state.columns = [];
    state.rows = [];
    state.generatedSql = "";
    el.questionInput.value = "";
    el.customClarifyInput.value = "";
    el.tableFilterInput.value = "";
    updateCharCount();
    hideAllOutputs();
    el.emptyResultsState.classList.remove("hidden");
    el.resultsControls.classList.add("hidden");
    el.resultsMeta.textContent = "Submit a question to inspect database records.";
    el.questionInput.focus();
  }

  // -------------------------------------------------------------------------
  // Backend Connectivity (/health and /schema)
  // -------------------------------------------------------------------------

  async function loadHealth() {
    try {
      const response = await fetch(`${API_BASE}/health`);
      if (!response.ok) throw new Error("Health endpoint unavailable");
      const data = await response.json();

      const dbLabel = data.database_connected ? "PostgreSQL connected" : "PostgreSQL offline";
      const aiLabel = data.llm_configured ? "Gemini ready" : "Gemini key missing";
      el.healthSummary.textContent = `${dbLabel} · ${aiLabel}`;
    } catch (_err) {
      el.healthSummary.textContent = "Backend API unreachable at " + (API_BASE || "current origin");
    }
  }

  async function loadSchema() {
    try {
      const response = await fetch(`${API_BASE}/schema`);
      if (!response.ok) throw new Error("Schema fetch failed");
      const schema = await response.json();

      el.dbNameLabel.textContent = schema.database_name || "queryguard_db";
      el.schemaList.innerHTML = "";

      (schema.tables || []).forEach((table) => {
        const wrapper = document.createElement("div");
        wrapper.className = "schema-table-item";

        const title = document.createElement("h3");
        title.className = "schema-table-name";
        title.textContent = table.table_name;
        wrapper.appendChild(title);

        const list = document.createElement("ul");
        list.className = "schema-columns";

        (table.columns || []).forEach((col) => {
          const li = document.createElement("li");
          li.className = "schema-column-row";

          const nameSpan = document.createElement("span");
          nameSpan.className = "col-name";
          let suffix = "";
          if (col.is_primary_key) suffix = " (PK)";
          else if (col.is_foreign_key) suffix = " (FK)";
          nameSpan.textContent = `${col.name}${suffix}`;

          const typeSpan = document.createElement("span");
          typeSpan.className = "col-type";
          typeSpan.textContent = simplifyType(col.data_type);

          li.appendChild(nameSpan);
          li.appendChild(typeSpan);
          list.appendChild(li);
        });

        wrapper.appendChild(list);
        el.schemaList.appendChild(wrapper);
      });
    } catch (_err) {
      el.schemaList.innerHTML =
        '<p class="meta-text">Could not load database schema. Verify FastAPI is running.</p>';
    }
  }

  function simplifyType(rawType) {
    if (!rawType) return "";
    if (rawType.includes("character")) return "varchar";
    if (rawType.includes("timestamp")) return "timestamp";
    return rawType;
  }

  // -------------------------------------------------------------------------
  // Query & Clarification Submission
  // -------------------------------------------------------------------------

  async function handleSubmitQuestion() {
    const question = el.questionInput.value.trim();
    if (question.length < 3) {
      showError("Invalid Input", "Please enter a natural-language question with at least 3 characters.");
      return;
    }

    hideAllOutputs();
    setLoading(true, "Analyzing intent and checking for ambiguity...");

    try {
      const response = await fetch(`${API_BASE}/query`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question, session_id: state.sessionId }),
      });

      const data = await parseApiResponse(response);
      handlePipelineResponse(data);
    } catch (err) {
      showError("Request Error", err.message || "Unable to reach the QueryGuard backend.");
    } finally {
      setLoading(false);
    }
  }

  async function handleSubmitClarification(selectionPayload) {
    if (!state.sessionId || !state.clarificationId) {
      showError("Session Expired", "Please submit your question again to start a fresh clarification session.");
      return;
    }

    hideAllOutputs();
    setLoading(true, "Generating, validating, and verifying PostgreSQL query...");

    try {
      const response = await fetch(`${API_BASE}/clarify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          session_id: state.sessionId,
          clarification_id: state.clarificationId,
          ...selectionPayload,
        }),
      });

      const data = await parseApiResponse(response);
      handlePipelineResponse(data);
    } catch (err) {
      showError("Clarification Error", err.message || "Failed to process clarification.");
    } finally {
      setLoading(false);
    }
  }

  async function parseApiResponse(response) {
    let payload = null;
    try {
      payload = await response.json();
    } catch (_err) {
      throw new Error(`Server returned HTTP ${response.status} with an unreadable response.`);
    }

    if (!response.ok) {
      const detail = payload?.detail || payload?.error_message || `HTTP ${response.status}`;
      throw new Error(typeof detail === "string" ? detail : JSON.stringify(detail));
    }
    return payload;
  }

  function handlePipelineResponse(data) {
    if (data.session_id) {
      state.sessionId = data.session_id;
    }

    if (data.status === "needs_clarification") {
      state.clarificationId = data.clarification_id;
      renderClarification(data);
      return;
    }

    if (data.status === "rejected" || data.status === "error") {
      renderSqlAndMetadata(data);
      const badgeText = data.status === "rejected" ? "Query Rejected" : "Execution Error";
      const reason =
        data.error_message ||
        (data.validation_errors && data.validation_errors.join("; ")) ||
        data.verification_reason ||
        "Query did not pass validation.";
      showError(badgeText, reason);
      return;
    }

    if (data.status === "success") {
      renderSqlAndMetadata(data);
      renderResults(data);
    }
  }

  // -------------------------------------------------------------------------
  // UI Rendering Helpers
  // -------------------------------------------------------------------------

  function setLoading(active, titleText = "Processing...") {
    state.isLoading = active;
    el.submitQueryBtn.disabled = active;
    el.loadingTitle.textContent = titleText;
    el.loadingSection.classList.toggle("hidden", !active);
  }

  function hideAllOutputs() {
    el.errorSection.classList.add("hidden");
    el.clarificationSection.classList.add("hidden");
    el.sqlPanel.classList.add("hidden");
    el.tableWrapper.classList.add("hidden");
    el.resultsControls.classList.add("hidden");
  }

  function showError(badgeTitle, message) {
    el.errorBadge.textContent = badgeTitle;
    el.errorMessage.textContent = message;
    el.errorSection.classList.remove("hidden");
  }

  function renderClarification(data) {
    el.ambiguityReason.textContent =
      data.ambiguity_reason || "Your question has multiple valid interpretations.";
    el.clarificationQuestion.textContent =
      data.clarification_question || "How would you like QueryGuard to interpret this?";
    el.clarificationOptions.innerHTML = "";
    el.customClarifyInput.value = "";

    (data.clarification_options || []).forEach((option) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "clarify-option-btn";

      const title = document.createElement("span");
      title.className = "clarify-option-title";
      title.textContent = option.label;
      btn.appendChild(title);

      if (option.description) {
        const desc = document.createElement("span");
        desc.className = "clarify-option-desc";
        desc.textContent = option.description;
        btn.appendChild(desc);
      }

      btn.addEventListener("click", () => {
        handleSubmitClarification({
          selected_option_id: option.id,
          selected_option_label: option.label,
        });
      });

      el.clarificationOptions.appendChild(btn);
    });

    el.clarificationSection.classList.remove("hidden");
  }

  function renderSqlAndMetadata(data) {
    if (!data.generated_sql) {
      el.sqlPanel.classList.add("hidden");
      return;
    }

    state.generatedSql = data.generated_sql;
    el.sqlPreviewCode.textContent = data.generated_sql;

    const parts = [];
    if (data.clarified_question) {
      parts.push(`Prompt: ${data.clarified_question}`);
    }
    if (data.regenerated) {
      parts.push("Auto-corrected once after verification feedback");
    }
    el.questionSummaryMeta.textContent = parts.join(" · ");

    // Validation badge
    const valOk = data.validation_status === "PASSED";
    el.validationBadge.textContent = valOk ? "SQLGlot: Passed" : "SQLGlot: Rejected";
    el.validationBadge.className = `status-label ${valOk ? "status-success" : "status-danger"}`;

    // Verification badge
    if (data.verification_status === "VERIFIED") {
      el.verificationBadge.textContent = "Intent: Verified";
      el.verificationBadge.className = "status-label status-success";
    } else if (data.verification_status === "FAILED") {
      el.verificationBadge.textContent = "Intent: Mismatch";
      el.verificationBadge.className = "status-label status-danger";
    } else {
      el.verificationBadge.textContent = "Intent: Pending";
      el.verificationBadge.className = "status-label status-warning";
    }

    el.interpretationText.textContent = data.interpretation || "—";
    el.explanationText.textContent = data.explanation || "—";
    el.verificationReasonText.textContent = data.verification_reason || "—";

    el.sqlPanel.classList.remove("hidden");
  }

  function renderResults(data) {
    state.columns = data.columns || [];
    state.rows = data.rows || [];

    const rowCount = data.row_count ?? state.rows.length;
    const durationText =
      typeof data.execution_time_ms === "number" ? `${data.execution_time_ms} ms` : "";
    el.resultsMeta.textContent = durationText
      ? `${rowCount} row${rowCount === 1 ? "" : "s"} returned · ${durationText}`
      : `${rowCount} row${rowCount === 1 ? "" : "s"} returned`;

    el.emptyResultsState.classList.add("hidden");
    el.resultsControls.classList.remove("hidden");
    el.tableFilterInput.value = "";

    renderTableHeader();
    renderRows("");
    el.tableWrapper.classList.remove("hidden");
  }

  function isNumericColumn(colName) {
    if (!state.rows.length) return false;
    for (const row of state.rows) {
      const val = row[colName];
      if (val !== null && val !== undefined) {
        return typeof val === "number";
      }
    }
    return false;
  }

  function renderTableHeader() {
    el.resultsTableHead.innerHTML = "";
    const tr = document.createElement("tr");

    state.columns.forEach((col) => {
      const th = document.createElement("th");
      th.textContent = col;
      if (isNumericColumn(col)) {
        th.classList.add("num-cell");
      }
      tr.appendChild(th);
    });

    el.resultsTableHead.appendChild(tr);
  }

  function renderRows(filterText) {
    el.resultsTableBody.innerHTML = "";

    const filtered = !filterText
      ? state.rows
      : state.rows.filter((row) =>
          state.columns.some((col) =>
            String(row[col] ?? "")
              .toLowerCase()
              .includes(filterText)
          )
        );

    if (filtered.length === 0) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = Math.max(state.columns.length, 1);
      td.textContent = state.rows.length === 0
        ? "Query executed successfully, but returned 0 rows."
        : "No rows match your filter.";
      tr.appendChild(td);
      el.resultsTableBody.appendChild(tr);
      return;
    }

    const numericCols = new Set(state.columns.filter(isNumericColumn));

    filtered.forEach((row) => {
      const tr = document.createElement("tr");
      state.columns.forEach((col) => {
        const td = document.createElement("td");
        const value = row[col];
        if (numericCols.has(col)) {
          td.classList.add("num-cell");
          td.textContent = value === null || value === undefined ? "—" : formatNumber(value);
        } else {
          td.textContent = value === null || value === undefined ? "—" : String(value);
        }
        tr.appendChild(td);
      });
      el.resultsTableBody.appendChild(tr);
    });
  }

  function formatNumber(num) {
    if (Number.isInteger(num)) return num.toLocaleString();
    return Number(num).toLocaleString(undefined, { maximumFractionDigits: 2 });
  }

  function exportCsv() {
    if (!state.columns.length) return;
    const escapeCell = (val) => {
      const text = val === null || val === undefined ? "" : String(val);
      if (/[",\n]/.test(text)) {
        return `"${text.replace(/"/g, '""')}"`;
      }
      return text;
    };

    const lines = [
      state.columns.map(escapeCell).join(","),
      ...state.rows.map((row) => state.columns.map((c) => escapeCell(row[c])).join(",")),
    ];

    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "queryguard_results.csv";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }

  document.addEventListener("DOMContentLoaded", init);
})();
