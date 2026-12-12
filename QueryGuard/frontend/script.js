/**
 * QueryGuard Frontend Controller (Vanilla JavaScript)
 * Supports Stage 1 Sample E-Commerce mode and Stage 2 Connect Your Own PostgreSQL mode.
 * Credentials are submitted directly over POST to the backend and are NEVER stored in
 * browser storage, URLs, or logs.
 */

(() => {
  "use strict";

  const isFastApiOrigin =
    window.location.protocol.startsWith("http") &&
    (window.location.port === "8000" || window.location.port === "");
  const API_BASE = isFastApiOrigin ? "" : "http://127.0.0.1:8000";

  function generateSessionId() {
    if (window.crypto && typeof window.crypto.randomUUID === "function") {
      return window.crypto.randomUUID();
    }
    return "sess-" + Math.random().toString(36).slice(2) + Date.now().toString(36);
  }

  const state = {
    sessionId: generateSessionId(),
    clarificationId: null,
    dbMode: "sample", // "sample" | "custom"
    connectionName: "Sample E-Commerce Database",
    databaseName: "queryguard_db",
    activeSchema: null,
    columns: [],
    rows: [],
    generatedSql: "",
    isLoading: false,
    isConnecting: false,
  };

  const SAMPLE_EXAMPLES = [
    { label: "Show me the best customers", question: "Show me the best customers" },
    { label: "What are the top products?", question: "What are the top products?" },
    { label: "Show recent orders", question: "Show recent orders" },
    {
      label: "Revenue by category (delivered)",
      question: "Show total revenue by product category for delivered orders",
    },
    {
      label: "Top 5 customers by spending",
      question: "List top 5 customers by total spending",
    },
  ];

  // DOM References
  const el = {
    switchDbHeaderBtn: document.getElementById("switchDbHeaderBtn"),
    resetSessionBtn: document.getElementById("resetSessionBtn"),
    dbModeBadge: document.getElementById("dbModeBadge"),
    dbNameLabel: document.getElementById("dbNameLabel"),
    healthSummary: document.getElementById("healthSummary"),
    schemaList: document.getElementById("schemaList"),
    relationshipsSection: document.getElementById("relationshipsSection"),
    relationshipsList: document.getElementById("relationshipsList"),
    activeModePill: document.getElementById("activeModePill"),
    activeDbTitle: document.getElementById("activeDbTitle"),
    activeDbSubtitle: document.getElementById("activeDbSubtitle"),
    openDbSelectorBtn: document.getElementById("openDbSelectorBtn"),
    disconnectDbBtn: document.getElementById("disconnectDbBtn"),
    dbPrivilegeWarning: document.getElementById("dbPrivilegeWarning"),
    dbPrivilegeWarningText: document.getElementById("dbPrivilegeWarningText"),
    dbModeSection: document.getElementById("db-mode-section"),
    closeDbSelectorBtn: document.getElementById("closeDbSelectorBtn"),
    sampleOptionCard: document.getElementById("sampleOptionCard"),
    customOptionCard: document.getElementById("customOptionCard"),
    useSampleDbBtn: document.getElementById("useSampleDbBtn"),
    showConnectFormBtn: document.getElementById("showConnectFormBtn"),
    customConnectWrapper: document.getElementById("customConnectWrapper"),
    cancelConnectFormBtn: document.getElementById("cancelConnectFormBtn"),
    dbConnectForm: document.getElementById("dbConnectForm"),
    connNameInput: document.getElementById("connNameInput"),
    dbTypeSelect: document.getElementById("dbTypeSelect"),
    dbHostInput: document.getElementById("dbHostInput"),
    dbPortInput: document.getElementById("dbPortInput"),
    dbNameInput: document.getElementById("dbNameInput"),
    dbUserInput: document.getElementById("dbUserInput"),
    dbPasswordInput: document.getElementById("dbPasswordInput"),
    togglePasswordBtn: document.getElementById("togglePasswordBtn"),
    connectFeedbackBox: document.getElementById("connectFeedbackBox"),
    testConnectionBtn: document.getElementById("testConnectionBtn"),
    connectDatabaseBtn: document.getElementById("connectDatabaseBtn"),
    workspaceHeading: document.getElementById("workspaceHeading"),
    queryForm: document.getElementById("queryForm"),
    questionInput: document.getElementById("questionInput"),
    charCount: document.getElementById("charCount"),
    submitQueryBtn: document.getElementById("submitQueryBtn"),
    exampleButtons: document.getElementById("exampleButtons"),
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
    renderDatabaseModeUI();
    renderExamples();
    loadHealth();
    loadDatabaseStatus();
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

    el.resetSessionBtn.addEventListener("click", resetQueryOutput);

    el.openDbSelectorBtn.addEventListener("click", () => toggleDbSelector(true));
    el.switchDbHeaderBtn.addEventListener("click", () => toggleDbSelector(true));
    el.closeDbSelectorBtn.addEventListener("click", () => toggleDbSelector(false));

    el.useSampleDbBtn.addEventListener("click", handleUseSampleDatabase);
    el.showConnectFormBtn.addEventListener("click", () => {
      el.customConnectWrapper.classList.remove("hidden");
      clearConnectFeedback();
      el.dbHostInput.focus();
    });
    el.cancelConnectFormBtn.addEventListener("click", () => {
      el.customConnectWrapper.classList.add("hidden");
      clearConnectFeedback();
    });

    el.togglePasswordBtn.addEventListener("click", () => {
      const showing = el.dbPasswordInput.type === "text";
      el.dbPasswordInput.type = showing ? "password" : "text";
      el.togglePasswordBtn.textContent = showing ? "Show" : "Hide";
      el.togglePasswordBtn.setAttribute("aria-label", showing ? "Show password" : "Hide password");
    });

    el.testConnectionBtn.addEventListener("click", handleTestConnection);
    el.dbConnectForm.addEventListener("submit", (event) => {
      event.preventDefault();
      handleConnectDatabase();
    });
    el.disconnectDbBtn.addEventListener("click", handleDisconnectDatabase);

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

  function resetQueryOutput() {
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
  // Stage 2: Database Selection & Connection Handlers
  // -------------------------------------------------------------------------

  function toggleDbSelector(visible) {
    el.dbModeSection.classList.toggle("hidden", !visible);
    el.closeDbSelectorBtn.classList.toggle("hidden", !visible);
    if (visible) {
      el.dbModeSection.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }

  function readConnectionPayload() {
    const portVal = parseInt(el.dbPortInput.value, 10);
    return {
      session_id: state.sessionId,
      connection_name: el.connNameInput.value.trim() || null,
      db_type: el.dbTypeSelect.value || "postgresql",
      host: el.dbHostInput.value.trim(),
      port: Number.isFinite(portVal) ? portVal : 5432,
      database_name: el.dbNameInput.value.trim(),
      username: el.dbUserInput.value.trim(),
      password: el.dbPasswordInput.value,
    };
  }

  function validateConnectionPayload(payload) {
    if (!payload.host) return "Please enter a PostgreSQL host (e.g., localhost).";
    if (!payload.port || payload.port < 1 || payload.port > 65535) {
      return "Port must be between 1 and 65535.";
    }
    if (!payload.database_name) return "Please enter the PostgreSQL database name.";
    if (!payload.username) return "Please enter the PostgreSQL username.";
    return null;
  }

  function setConnectionBusy(busy, actionLabel = "") {
    state.isConnecting = busy;
    el.testConnectionBtn.disabled = busy;
    el.connectDatabaseBtn.disabled = busy;
    el.useSampleDbBtn.disabled = busy;
    el.disconnectDbBtn.disabled = busy;
    if (busy && actionLabel) {
      showConnectFeedback("info", actionLabel);
    }
  }

  function showConnectFeedback(kind, message) {
    el.connectFeedbackBox.textContent = message;
    el.connectFeedbackBox.className = "connect-feedback";
    if (kind === "success") el.connectFeedbackBox.classList.add("is-success");
    else if (kind === "error") el.connectFeedbackBox.classList.add("is-error");
    else if (kind === "warning") el.connectFeedbackBox.classList.add("is-warning");
    el.connectFeedbackBox.classList.remove("hidden");
  }

  function clearConnectFeedback() {
    el.connectFeedbackBox.textContent = "";
    el.connectFeedbackBox.className = "connect-feedback hidden";
  }

  async function handleTestConnection() {
    const payload = readConnectionPayload();
    const clientErr = validateConnectionPayload(payload);
    if (clientErr) {
      showConnectFeedback("error", clientErr);
      return;
    }

    setConnectionBusy(true, "Testing PostgreSQL connection...");
    try {
      const response = await fetch(`${API_BASE}/api/database/test-connection`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await parseApiResponse(response);
      const warningSuffix = data.security_warning ? ` (${data.security_warning})` : "";
      showConnectFeedback(
        data.is_readonly_account ? "success" : "warning",
        `${data.message}${warningSuffix}`
      );
    } catch (err) {
      showConnectFeedback("error", err.message || "Could not connect to PostgreSQL.");
    } finally {
      setConnectionBusy(false);
    }
  }

  async function handleConnectDatabase() {
    const payload = readConnectionPayload();
    const clientErr = validateConnectionPayload(payload);
    if (clientErr) {
      showConnectFeedback("error", clientErr);
      return;
    }

    setConnectionBusy(true, "Connecting and inspecting PostgreSQL schema...");
    try {
      const response = await fetch(`${API_BASE}/api/database/connect`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await parseApiResponse(response);

      // Clear password field immediately so secrets never linger in DOM
      el.dbPasswordInput.value = "";
      el.dbPasswordInput.type = "password";
      el.togglePasswordBtn.textContent = "Show";

      state.sessionId = data.session_id || state.sessionId;
      state.dbMode = "custom";
      state.connectionName = data.connection_name || data.database_name;
      state.databaseName = data.database_name;

      renderPrivilegeWarning(data.is_readonly_account, data.security_warning);
      renderSchema(data.schema);
      renderDatabaseModeUI();
      renderExamples();
      resetQueryOutput();

      showConnectFeedback("success", data.message);
      toggleDbSelector(false);
      el.customConnectWrapper.classList.add("hidden");
    } catch (err) {
      showConnectFeedback("error", err.message || "Failed to connect to database.");
    } finally {
      setConnectionBusy(false);
    }
  }

  async function handleUseSampleDatabase() {
    if (state.dbMode === "custom") {
      await handleDisconnectDatabase();
    } else {
      state.dbMode = "sample";
      state.connectionName = "Sample E-Commerce Database";
      renderPrivilegeWarning(true, null);
      await loadSchema();
      renderDatabaseModeUI();
      renderExamples();
    }
    toggleDbSelector(false);
    el.customConnectWrapper.classList.add("hidden");
  }

  async function handleDisconnectDatabase() {
    setConnectionBusy(true);
    try {
      const response = await fetch(`${API_BASE}/api/database/disconnect`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ session_id: state.sessionId }),
      });
      await parseApiResponse(response);

      el.dbPasswordInput.value = "";
      state.dbMode = "sample";
      state.connectionName = "Sample E-Commerce Database";
      state.databaseName = "queryguard_db";
      renderPrivilegeWarning(true, null);
      await loadSchema();
      renderDatabaseModeUI();
      renderExamples();
      resetQueryOutput();
    } catch (err) {
      showError("Disconnect Error", err.message || "Unable to disconnect cleanly.");
    } finally {
      setConnectionBusy(false);
    }
  }

  function renderPrivilegeWarning(isReadonly, warningText) {
    if (!isReadonly && warningText) {
      el.dbPrivilegeWarningText.textContent = warningText;
      el.dbPrivilegeWarning.classList.remove("hidden");
    } else {
      el.dbPrivilegeWarningText.textContent = "";
      el.dbPrivilegeWarning.classList.add("hidden");
    }
  }

  function renderDatabaseModeUI() {
    const isCustom = state.dbMode === "custom";
    const tableCount = state.activeSchema?.tables?.length || 0;

    el.sampleOptionCard.classList.toggle("is-active", !isCustom);
    el.customOptionCard.classList.toggle("is-active", isCustom);
    el.disconnectDbBtn.classList.toggle("hidden", !isCustom);
    el.closeDbSelectorBtn.classList.remove("hidden");

    if (isCustom) {
      el.activeModePill.textContent = "Custom PostgreSQL";
      el.activeModePill.className = "status-label status-info";
      el.activeDbTitle.textContent =
        state.connectionName && state.connectionName !== state.databaseName
          ? `${state.connectionName} (${state.databaseName})`
          : state.databaseName;
      el.activeDbSubtitle.textContent = `Connected external database · ${tableCount} table${tableCount === 1 ? "" : "s"} inspected · Read-only transaction guard active`;
      el.dbModeBadge.textContent = "Custom DB Mode";
      el.workspaceHeading.textContent = `Ask questions about ${state.databaseName} in plain English`;
      el.questionInput.placeholder =
        "Ask a natural-language question using the tables shown in the Database Schema sidebar...";
    } else {
      el.activeModePill.textContent = "Sample Database";
      el.activeModePill.className = "status-label status-success";
      el.activeDbTitle.textContent = `Sample E-Commerce Database (${state.databaseName})`;
      el.activeDbSubtitle.textContent =
        "Preloaded e-commerce database · Read-only PostgreSQL execution active";
      el.dbModeBadge.textContent = "Sample Mode";
      el.workspaceHeading.textContent = "Ask questions about your sales data in plain English";
      el.questionInput.placeholder =
        "e.g., Show me the best customers, or Total revenue by product category in 2026";
    }
  }

  function renderExamples() {
    el.exampleButtons.innerHTML = "";
    const examples = state.dbMode === "custom" ? buildDynamicCustomExamples() : SAMPLE_EXAMPLES;

    examples.forEach((item) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "example-btn";
      btn.setAttribute("data-question", item.question);
      btn.textContent = item.label;
      el.exampleButtons.appendChild(btn);
    });
  }

  function buildDynamicCustomExamples() {
    const tables = state.activeSchema?.tables || [];
    if (!tables.length) {
      return [
        { label: "List available tables", question: "Show the first 10 records from the main table" },
      ];
    }

    const tableNames = new Set(tables.map((t) => t.table_name.toLowerCase()));
    if (tableNames.has("employees") && tableNames.has("departments")) {
      return [
        {
          label: "Employees earning > 50,000",
          question: "Show employees earning more than 50000",
        },
        {
          label: "Headcount & avg salary by department",
          question: "Show employee count and average salary by department",
        },
        {
          label: "Top 5 employees by salary",
          question: "List top 5 employees by salary",
        },
        {
          label: "Best employees (triggers clarification)",
          question: "Show me the best employees",
        },
      ];
    }

    const dynamic = [];
    const primary = tables[0];
    dynamic.push({
      label: `First 10 ${primary.table_name}`,
      question: `Show the first 10 rows from ${primary.table_name}`,
    });
    dynamic.push({
      label: `Count ${primary.table_name}`,
      question: `How many total records are in ${primary.table_name}?`,
    });

    const numericCol = (primary.columns || []).find((c) =>
      /int|numeric|decimal|real|double|float/i.test(c.data_type) && !c.is_primary_key && !c.is_foreign_key
    );
    if (numericCol) {
      dynamic.push({
        label: `Top 5 ${primary.table_name} by ${numericCol.name}`,
        question: `List top 5 ${primary.table_name} by ${numericCol.name}`,
      });
    }

    if (tables.length > 1) {
      const rel = (state.activeSchema?.relationships || [])[0];
      if (rel) {
        dynamic.push({
          label: `${rel.from_table} count by ${rel.to_table}`,
          question: `Show count of ${rel.from_table} grouped by ${rel.to_table}`,
        });
      }
    }

    return dynamic;
  }

  // -------------------------------------------------------------------------
  // Backend Connectivity (/health, /api/database/status, /api/database/schema)
  // -------------------------------------------------------------------------

  async function loadHealth() {
    try {
      const response = await fetch(`${API_BASE}/health`);
      if (!response.ok) throw new Error("Health endpoint unavailable");
      const data = await response.json();

      const dbLabel = data.database_connected ? "Sample PG ready" : "Sample PG offline";
      const aiLabel = data.llm_configured ? "Gemini ready" : "Gemini key missing";
      el.healthSummary.textContent = `${dbLabel} · ${aiLabel}`;
    } catch (_err) {
      el.healthSummary.textContent = "Backend API unreachable at " + (API_BASE || "current origin");
    }
  }

  async function loadDatabaseStatus() {
    try {
      const response = await fetch(
        `${API_BASE}/api/database/status?session_id=${encodeURIComponent(state.sessionId)}`
      );
      if (!response.ok) return;
      const status = await response.json();
      state.dbMode = status.mode || "sample";
      state.connectionName = status.connection_name || "Sample E-Commerce Database";
      state.databaseName = status.database_name || "queryguard_db";
      renderPrivilegeWarning(status.is_readonly_account, status.security_warning);
      renderDatabaseModeUI();
    } catch (_err) {
      // Ignore quietly; loadSchema handles offline feedback
    }
  }

  async function loadSchema() {
    try {
      const response = await fetch(
        `${API_BASE}/api/database/schema?session_id=${encodeURIComponent(state.sessionId)}`
      );
      if (!response.ok) throw new Error("Schema fetch failed");
      const schema = await response.json();
      renderSchema(schema);
      renderDatabaseModeUI();
      renderExamples();
    } catch (_err) {
      el.schemaList.innerHTML =
        '<p class="meta-text">Could not load database schema. Verify FastAPI is running.</p>';
    }
  }

  function renderSchema(schema) {
    state.activeSchema = schema;
    state.databaseName = schema.database_name || state.databaseName;
    el.dbNameLabel.textContent = schema.database_name || "queryguard_db";
    el.schemaList.innerHTML = "";

    const tables = schema.tables || [];
    if (!tables.length) {
      el.schemaList.innerHTML =
        '<p class="meta-text">No public tables discovered in this database.</p>';
    } else {
      tables.forEach((table) => {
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
    }

    const relationships = schema.relationships || [];
    el.relationshipsList.innerHTML = "";
    if (relationships.length) {
      relationships.forEach((rel) => {
        const li = document.createElement("li");
        li.className = "relationship-item";
        li.textContent = `${rel.from_table}.${rel.from_column} -> ${rel.to_table}.${rel.to_column}`;
        el.relationshipsList.appendChild(li);
      });
      el.relationshipsSection.classList.remove("hidden");
    } else {
      el.relationshipsSection.classList.add("hidden");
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

    const valOk = data.validation_status === "PASSED";
    el.validationBadge.textContent = valOk ? "SQLGlot: Passed" : "SQLGlot: Rejected";
    el.validationBadge.className = `status-label ${valOk ? "status-success" : "status-danger"}`;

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
      td.textContent =
        state.rows.length === 0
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
