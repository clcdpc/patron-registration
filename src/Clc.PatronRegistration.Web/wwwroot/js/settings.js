(() => {
    const search = document.querySelector("#setting-search");
    const searchStatus = document.querySelector("#search-status");
    const editor = document.querySelector("#settings-editor");
    const form = document.querySelector("#settings-form");
    const htmlPreviewPolicy = (() => {
        const data = editor?.dataset;
        const values = (value) => String(value || "").split(",").map((item) => item.trim()).filter(Boolean);
        if (!data?.htmlPreviewTags || !data.htmlPreviewAttributes || !data.htmlPreviewSchemes) return null;
        const tags = values(data.htmlPreviewTags);
        const attributes = values(data.htmlPreviewAttributes);
        const schemes = values(data.htmlPreviewSchemes);
        return tags.length && attributes.length && schemes.length
            ? { allowedTags: new Set(tags), allowedAttributes: new Set(attributes), allowedSchemes: new Set(schemes) }
            : null;
    })();
    const reviewDialog = document.querySelector("#save-confirm");
    const revertDialog = document.querySelector("#revert-confirm");
    const statusRegion = document.querySelector("#settings-status");
    const imageUploadBlockedMessage = "Wait for the image upload to finish or choose another state before continuing.";
    const settingsUiStateStorageKey = "patron-registration.settings-admin.ui-state";
    const restoredSettingRows = new Set();
    let saveEvent = null;
    let pendingNavigation = null;
    let confirmedSubmission = null;
    const unsavedDialog = document.querySelector("#unsaved-changes-dialog");
    const editCancelDialog = document.querySelector("#edit-cancel-dialog");
    const livePreviewDialog = document.querySelector("#live-preview-confirm");
    let statusFilter = null;

    function settingsUiStateStorage() {
        try {
            return globalThis.sessionStorage || globalThis.window?.sessionStorage || null;
        } catch {
            return null;
        }
    }

    function readUiState() {
        const storage = settingsUiStateStorage();
        try {
            if (!storage || typeof storage.getItem !== "function") return {};
            const raw = storage.getItem(settingsUiStateStorageKey);
            if (!raw) return {};
            const parsed = JSON.parse(raw);
            if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
            const state = {};
            if (typeof parsed.search === "string") state.search = parsed.search;
            if (typeof parsed.status === "string") state.status = parsed.status;
            if (Array.isArray(parsed.openSettingKeys)) {
                state.openSettingKeys = [...new Set(parsed.openSettingKeys.filter((key) => typeof key === "string"))];
            }
            if (typeof parsed.lastOpenedSettingKey === "string") state.lastOpenedSettingKey = parsed.lastOpenedSettingKey;
            return state;
        } catch {
            return {};
        }
    }

    function writeUiState(changes = {}) {
        const storage = settingsUiStateStorage();
        try {
            if (!storage || typeof storage.setItem !== "function") return;
            const state = { ...readUiState(), ...changes };
            if (Array.isArray(state.openSettingKeys)) {
                state.openSettingKeys = [...new Set(state.openSettingKeys.filter((key) => typeof key === "string"))];
            }
            if ("lastOpenedSettingKey" in state && typeof state.lastOpenedSettingKey !== "string") delete state.lastOpenedSettingKey;
            storage.setItem(settingsUiStateStorageKey, JSON.stringify(state));
        } catch {
            // Session storage is optional; the editor remains usable without it.
        }
    }

    function captureOpenSettingKeys() {
        return [...(document.querySelectorAll(".setting-row") || [])]
            .filter((row) => row.open && row.dataset?.settingKey)
            .map((row) => row.dataset.settingKey);
    }

    function persistOpenSettingState() {
        const rows = [...(document.querySelectorAll(".setting-row") || [])];
        const openKeys = new Set(captureOpenSettingKeys());
        const knownKeys = rows.map((row) => row.dataset?.settingKey).filter(Boolean);
        const storedKeys = new Set(readUiState().openSettingKeys || []);
        knownKeys.forEach((key) => openKeys.has(key) ? storedKeys.add(key) : storedKeys.delete(key));
        writeUiState({ openSettingKeys: [...storedKeys] });
    }

    function handleSettingRowToggle(row) {
        // Batch rows are table rows, not disclosures.
        if (typeof row.open !== "boolean") return;
        persistOpenSettingState();
        if (restoredSettingRows.has(row)) {
            restoredSettingRows.delete(row);
            if (row.open) return;
        }
        if (row.open && typeof row.dataset?.settingKey === "string") {
            writeUiState({ lastOpenedSettingKey: row.dataset.settingKey });
            scrollOpenedSettingIntoView(row);
        }
    }

    function initializeSettingsContext(contextForm) {
        if (!contextForm) return;
        const organizationScope = contextForm.querySelector("#organization-scope");
        const formCodeScope = contextForm.querySelector("#form-code-scope");
        const selectors = [organizationScope, formCodeScope];

        // History can restore a different selection from the one rendered by Razor.
        function restoreContext() {
            for (const selector of selectors) {
                const loaded = selector.querySelector("option[selected]");
                if (loaded) loaded.selected = true;
            }
            formCodeScope.disabled = false;
        }

        function changeContext({ currentTarget }) {
            const requested = currentTarget.value;
            restoreContext();
            navigationGuard(() => {
                // Only the navigation GET targets the requested context. The current
                // page can stay open even after a successful requestSubmit().
                try {
                    currentTarget.value = requested;
                    formCodeScope.disabled = currentTarget === organizationScope;
                    contextForm.requestSubmit();
                } finally {
                    restoreContext();
                }
            }, currentTarget);
        }

        restoreContext();
        window.addEventListener("pageshow", restoreContext);
        selectors.forEach(selector => selector.addEventListener("change", changeContext));
    }

    initializeSettingsContext(document.querySelector(".settings-context"));

    function controls(row, selector) {
        try { return row?.querySelector?.(selector) || null; } catch { return null; }
    }

    function controlsAll(row, selector) {
        try { return [...(row?.querySelectorAll?.(selector) || [])]; } catch { return []; }
    }

    function sourceValue(row, value) {
        if (!value && row.dataset.valueType === "boolean") return "false";
        return String(value ?? "").replace(/\r\n?/g, "\n");
    }

    function normalizeValue(row, value) {
        const text = sourceValue(row, value);
        if (row?.dataset?.valueType === "boolean") return text.trim().toLowerCase() === "true" ? "true" : "false";
        if (row?.dataset?.valueType === "ip-prefixes" || controls(row, "[data-ip-prefix-editor]")) {
            return text.split(";").map((part) => part.trim()).filter(Boolean).join(";");
        }
        return text;
    }

    function ipPrefixValue(row) {
        return controlsAll(row, ".ip-prefix-input")
            .map((input) => String(input.value ?? "").trim())
            .filter(Boolean)
            .join(";");
    }

    function baselineState(row) {
        const mode = row?.dataset?.baselineMode || "customize";
        return { mode, operation: mode === "inherit" ? "RemoveOverride" : "Upsert", value: sourceValue(row, row.dataset.baselineValue) };
    }

    function booleanValueControls(row) {
        return controlsAll(row, ".boolean-value, .batch-value-choice");
    }

    function valueControls(row) {
        const booleanControls = booleanValueControls(row);
        if (booleanControls.length) return booleanControls;
        return controlsAll(row, ".setting-value:not(.setting-value-binding):not(.ip-prefix-input)");
    }

    // Number inputs reject some invariant catalog spellings on assignment, even
    // when the browser accepts them from the keyboard. Keep the original for POST.
    function controlSpelling(row, value) {
        switch (row.dataset.valueType) {
            case "enumeration": return value.toLowerCase();
            case "integer":
            case "nullableinteger": return value.trim().replace(/^\+/, "");
            case "decimal": {
                // NumberStyles.Number also permits grouping and a trailing sign.
                let text = value.trim().replace(/,/g, "");
                if (/[+-]$/.test(text)) text = text.slice(-1) + text.slice(0, -1).trimEnd();
                return text.replace(/^\+/, "").replace(/\.$/, "");
            }
            default: return value;
        }
    }

    function editorValue(row) {
        if (controls(row, "[data-ip-prefix-editor]")) return ipPrefixValue(row);
        const booleans = booleanValueControls(row);
        if (booleans.length) return booleans.find((control) => control.checked)?.dataset?.value || booleans.find((control) => control.checked)?.value || "false";
        const control = valueControls(row)[0];
        const value = control?.value ?? "";
        if (value && (control.type === "number" || row.dataset.valueType === "enumeration")) {
            const spelling = controlSpelling(row, value);
            const baseline = baselineState(row);
            if (baseline.mode === "customize" && spelling === controlSpelling(row, baseline.value)) return baseline.value;
            const applied = ensureEditorState(row).value;
            if (spelling === controlSpelling(row, applied)) return applied;
        }
        return value;
    }

    function setEditorValue(row, value) {
        const normalized = normalizeValue(row, value);
        if (controls(row, "[data-ip-prefix-editor]")) {
            const editor = controls(row, "[data-ip-prefix-editor]");
            const add = controls(row, ".ip-prefix-add");
            const values = normalized ? normalized.split(";") : [""];
            controlsAll(row, ".ip-prefix-row").forEach((prefixRow) => prefixRow.remove?.());
            values.forEach((prefix) => {
                if (typeof row._createPrefixRow === "function" && editor && add) editor.insertBefore(row._createPrefixRow(prefix), add);
            });
            return;
        }
        const booleans = booleanValueControls(row);
        if (booleans.length) {
            booleans.forEach((control) => { control.checked = normalizeValue(row, control.dataset?.value || control.value) === normalized; });
            return;
        }
        const control = valueControls(row)[0];
        if (!control) return;
        const spelling = controlSpelling(row, normalized);
        if (row.dataset.valueType === "enumeration") {
            control.value = [...control.options].find(option => option.value.toLowerCase() === spelling)?.value ?? normalized;
        } else control.value = spelling;
    }

    function ensureEditorState(row) {
        if (row?._settingsEditorState) return row._settingsEditorState;
        const baseline = baselineState(row);
        row._settingsEditorState = {
            mode: baseline.mode,
            value: baseline.mode === "customize" ? baseline.value : sourceValue(row, row.dataset.inheritedValue),
            editing: false,
            editModified: false
        };
        return row._settingsEditorState;
    }

    function proposedState(row) {
        if (typeof row?._settingsProposedState === "function") return row._settingsProposedState();
        const state = ensureEditorState(row);
        if (state.mode === "inherit") return { ...state, operation: "RemoveOverride", value: "" };
        return { ...state, mode: "customize", operation: "Upsert" };
    }

    function sameState(row, proposed, baseline = baselineState(row)) {
        // Sensitive values are never loaded into the browser. An empty
        // replacement while editing therefore leaves an inherited baseline
        // semantically untouched until a replacement is entered.
        if (row?.dataset?.sensitive === "true" && baseline.mode === "inherit" && proposed.mode === "customize" && !normalizeValue(row, proposed.value)) return true;
        if (proposed.mode !== baseline.mode) return false;
        return proposed.mode === "inherit" || normalizeValue(row, proposed.value) === normalizeValue(row, baseline.value);
    }

    function setBindingEnabled(row, enabled, state) {
        [".change-index", ".change-key", ".operation", ".setting-value-binding"].forEach((selector) => {
            controlsAll(row, selector).forEach((control) => { control.disabled = !enabled; });
        });
        const operation = controls(row, ".operation");
        const binding = controls(row, ".setting-value-binding");
        if (operation) operation.value = state.operation;
        if (binding && row.dataset.sensitive !== "true") binding.value = state.value;
    }

    function compactSourcePreview(value) {
        const normalized = String(value ?? "").replace(/\s+/g, " ").trim();
        if (!normalized) return "Blank";
        return normalized.length <= 160 ? normalized : `${normalized.slice(0, 160).trimEnd()}…`;
    }

    function isSafePreviewUri(value) {
        const normalized = String(value ?? "").trim().replace(/[\u0000-\u0020]+/g, "");
        const scheme = normalized.match(/^([a-z][a-z\d+.-]*):/i)?.[1]?.toLowerCase();
        return !scheme || htmlPreviewPolicy?.allowedSchemes.has(scheme) === true;
    }

    function escapeHtmlPreview(value) {
        return String(value ?? "")
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;");
    }

    function sanitizeHtmlPreview(value) {
        const source = String(value ?? "");
        if (!source) return "";
        if (htmlPreviewPolicy && typeof DOMParser === "function") {
            try {
                const parsed = new DOMParser().parseFromString(`<body>${source}</body>`, "text/html");
                const body = parsed?.body;
                if (!body) return escapeHtmlPreview(source);
                [...body.querySelectorAll("*")].forEach((element) => {
                    const name = element.tagName.toLowerCase();
                    if (!htmlPreviewPolicy.allowedTags.has(name)) {
                        element.remove();
                        return;
                    }
                    [...element.attributes].forEach((attribute) => {
                        const attributeName = attribute.name.toLowerCase();
                        if (!htmlPreviewPolicy.allowedAttributes.has(attributeName) ||
                            ((attributeName === "href" || attributeName === "src") && !isSafePreviewUri(attribute.value))) {
                            element.removeAttribute(attribute.name);
                        }
                    });
                });
                return body.innerHTML;
            } catch {
                return escapeHtmlPreview(source);
            }
        }
        return escapeHtmlPreview(source);
    }

    function updateHtmlPreview(frame, value) {
        const source = sanitizeHtmlPreview(value);
        if (frame.srcdoc === source) return;

        // Navigating an attached iframe adds steps to the page's Back history.
        const parent = frame.parentElement;
        const next = frame.nextSibling;
        frame.remove();
        frame.srcdoc = source;
        parent.insertBefore(frame, next);
    }

    function safeBrowserSummary(row, value, operation) {
        if (operation === "RemoveOverride") return row?.dataset?.hasInherited === "true" ? "Use inherited value" : "Remove customization";
        if (row?.dataset?.sensitive === "true") return "Replacement entered";
        value = normalizeValue(row, value);
        const valueType = row?.dataset?.valueType;
        if (row?.dataset?.batchRequired === "true") return String(value).toLowerCase() === "true" ? "Required" : "Optional";
        if (valueType === "boolean") return String(value).toLowerCase() === "true" ? "Yes" : "No";
        if (valueType === "enumeration" && String(value).toLowerCase() === "barcode") return "Barcode";
        if (valueType === "enumeration" && String(value).toLowerCase() === "magstripe") return "Magnetic stripe";
        if (row?.dataset?.htmlCapable === "true" || valueType === "longstring" || valueType === "html" || valueType === "emailtemplate") return compactSourcePreview(value);
        return String(value ?? "").trim() || "Blank";
    }

    function renderBrowserPendingSummary(row, state) {
        const summary = controls(row, ".summary-value");
        const status = controls(row, ".setting-status > span") || controls(row, ".setting-status");
        const pendingValue = safeBrowserSummary(row, state.value, state.operation);
        const text = `Unsaved: ${pendingValue}`;
        if (summary) {
            summary.textContent = text;
            summary.setAttribute?.("title", text);
        }
        if (status) status.textContent = "Unsaved in this browser";
    }

    function updateEditorAvailability(row, state) {
        const enabled = Boolean(state.editing);
        valueControls(row).forEach((control) => {
            const tagName = String(control.tagName || "").toUpperCase();
            const type = String(control.type || "").toLowerCase();
            const canReadOnly = tagName === "TEXTAREA" || (tagName === "INPUT" && ["text", "email", "url", "number", "password"].includes(type));
            if (canReadOnly) {
                control.readOnly = !enabled;
                control.disabled = false;
            } else control.disabled = !enabled;
        });
        controlsAll(row, ".ip-prefix-input").forEach((control) => {
            control.readOnly = !enabled;
            control.disabled = false;
        });
        controlsAll(row, ".ip-prefix-add, .ip-prefix-remove").forEach((control) => { control.disabled = !enabled; });
        const reveal = controls(row, ".reveal-secret");
        if (reveal) reveal.disabled = !enabled;
        row.dataset.editing = state.editing ? "true" : "false";
        row.dataset.editModified = state.editModified ? "true" : "false";
    }

    function displayValue(row, value, hasValue = true) {
        if (row?.dataset?.sensitive === "true") return hasValue ? "Configured" : "Not configured";
        if (!hasValue) return "Not configured";
        const text = value === null || value === undefined ? "" : String(value);
        if (!text) return "Blank";
        if (row?.dataset?.batchRequired === "true") return text.trim().toLowerCase() === "true" ? "Required" : "Optional";
        if (row?.dataset?.valueType === "boolean") return text.trim().toLowerCase() === "true" ? "Yes" : "No";
        if (row?.dataset?.valueType === "enumeration") {
            if (text.toLowerCase() === "barcode") return "Barcode";
            if (text.toLowerCase() === "magstripe") return "Magnetic stripe";
        }
        if (row?.dataset?.valueType === "ip-prefixes" || row?.dataset?.settingKey === "show_dl_ips") return text.split(";").map((part) => part.trim()).filter(Boolean).join(", ");
        if (row?.dataset?.valueType === "date" || row?.dataset?.valueType === "nullabledate") {
            const date = /^\d{4}-\d{2}-\d{2}$/.test(text) ? new Date(`${text}T00:00:00Z`) : null;
            if (date && !Number.isNaN(date.valueOf())) return new Intl.DateTimeFormat(undefined, { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" }).format(date);
        }
        if (row?.dataset?.settingKey === "reset_seconds") return `${text} seconds`;
        if (row?.dataset?.valueType === "image") return row.dataset.imageInheritedFileName || "Uploaded image";
        return text;
    }

    function updateIdleSurface(row, state) {
        const idle = controls(row, "[data-idle-surface]");
        const editor = controls(row, "[data-editor-surface]");
        if (!idle || !editor) return;
        idle.hidden = Boolean(state.editing);
        editor.hidden = !state.editing;

        if (state.editing) return;
        const hasInherited = row?.dataset?.hasInherited === "true";
        const inheritedValue = row?.dataset?.inheritedValue || "";
        const useInherited = state.mode === "inherit";
        const value = useInherited ? inheritedValue : state.value || "";
        const hasValue = useInherited ? hasInherited : true;
        const html = controls(idle, "[data-idle-html]");
        const text = controls(idle, "[data-idle-text]");
        if (html) {
            const htmlValue = useInherited ? row?.dataset?.inheritedHtml || inheritedValue : value;
            html.hidden = !hasValue || !htmlValue;
            updateHtmlPreview(html, htmlValue);
        }
        if (text) {
            text.hidden = Boolean(html && !html.hidden);
            if (row?.dataset?.valueType === "longstring" || row?.dataset?.valueType === "html" || row?.dataset?.valueType === "emailtemplate") {
                text.textContent = hasValue && value ? value : displayValue(row, value, hasValue);
            } else {
                text.textContent = displayValue(row, value, hasValue);
            }
        }
    }

    function resetSensitiveEditor(row) {
        if (row?.dataset?.sensitive !== "true") return;
        const input = controls(row, ".setting-value:not(.setting-value-binding)") || controls(row, ".setting-value");
        const reveal = controls(row, ".reveal-secret");
        if (input) {
            input.value = "";
            input.type = "password";
        }
        if (reveal) {
            reveal.textContent = "Reveal secret";
            reveal.setAttribute("aria-expanded", "false");
            reveal.setAttribute("aria-label", `Reveal ${row.dataset.displayName || "secret"}`);
        }
    }

    function focusAfterEdit(row) {
        (row.hidden ? statusFilter || search : controls(row, ".setting-change"))?.focus?.();
    }

    function closeEditCancelDialog(discard = false) {
        if (!editCancelDialog) return;
        const row = editCancelDialog._row;
        const trigger = editCancelDialog._trigger;
        const discardEdit = editCancelDialog._discardEdit;
        if (editCancelDialog.open) editCancelDialog.close();
        editCancelDialog._row = null;
        editCancelDialog._trigger = null;
        editCancelDialog._discardEdit = null;
        if (discard) discardEdit?.();
        else (row?.dataset?.editing === "true"
            ? controls(row, ".setting-value:not(.setting-value-binding)") || controls(row, ".ip-prefix-input, .ip-prefix-add") || controls(row, ".image-choose-another")
            : trigger)?.focus?.();
    }

    function openEditCancelDialog(row, trigger, discardEdit) {
        if (!editCancelDialog?.showModal) {
            discardEdit?.();
            return false;
        }
        editCancelDialog._row = row;
        editCancelDialog._trigger = trigger;
        editCancelDialog._discardEdit = discardEdit;
        editCancelDialog.showModal();
        editCancelDialog.querySelector?.("[data-edit-cancel-keep]")?.focus?.();
        return true;
    }

    function clearRevertTarget() {
        if (!revertDialog) return;
        const html = revertDialog.querySelector?.("[data-revert-html]");
        const text = revertDialog.querySelector?.("[data-revert-text]");
        const friendly = revertDialog.querySelector?.("[data-revert-friendly]");
        const image = revertDialog.querySelector?.("[data-revert-image]");
        const none = revertDialog.querySelector?.("[data-revert-none]");
        const sensitive = revertDialog.querySelector?.("[data-revert-sensitive]");
        [html, text, friendly, image, none, sensitive].forEach((element) => { if (element) element.hidden = true; });
        const preview = image?.querySelector?.("[data-revert-image-preview]");
        if (preview) {
            preview.hidden = true;
            preview.removeAttribute?.("src");
        }
        const file = image?.querySelector?.("[data-revert-image-file]");
        if (file) file.textContent = "";
    }

    function openRevertDialog(row, trigger) {
        if (!revertDialog?.showModal) return false;
        if (row?.dataset?.editing === "true") return false;
        const hasInherited = row?.dataset?.hasInherited === "true";
        const sensitive = row?.dataset?.sensitive === "true";
        const image = row?.dataset?.valueType === "image";
        const source = row?.dataset?.inheritedSource || "the inherited scope";
        const title = revertDialog.querySelector?.("#revert-confirm-title");
        const explanation = revertDialog.querySelector?.("[data-revert-explanation]");
        const keep = revertDialog.querySelector?.("[data-revert-keep]");
        const affirm = revertDialog.querySelector?.("[data-revert-affirm]");
        if (title) title.textContent = hasInherited
            ? `Revert to ${source} ${image ? "image" : "value"}?`
            : image ? "Remove image customization?" : "Remove customization?";
        if (explanation) explanation.textContent = hasInherited
            ? sensitive
                ? `An inherited value is configured by ${source}. The inherited secret cannot be displayed.`
                : `This setting will use the value inherited from ${source}.`
            : "No inherited value is configured for this setting. Removing this customization will leave the setting not configured.";
        if (keep) keep.textContent = image ? "Keep current image" : "Keep current value";
        if (affirm) affirm.textContent = hasInherited ? image ? "Use inherited image" : "Use inherited value" : image ? "Remove customization" : "Remove customization";

        clearRevertTarget();
        const html = revertDialog.querySelector?.("[data-revert-html]");
        const text = revertDialog.querySelector?.("[data-revert-text]");
        const friendly = revertDialog.querySelector?.("[data-revert-friendly]");
        const imageTarget = revertDialog.querySelector?.("[data-revert-image]");
        const none = revertDialog.querySelector?.("[data-revert-none]");
        const sensitiveTarget = revertDialog.querySelector?.("[data-revert-sensitive]");
        if (!hasInherited) {
            if (none) none.hidden = false;
        } else if (sensitive) {
            if (sensitiveTarget) sensitiveTarget.hidden = false;
        } else if (image) {
            const preview = imageTarget?.querySelector?.("[data-revert-image-preview]");
            const file = imageTarget?.querySelector?.("[data-revert-image-file]");
            if (preview && row.dataset.imageInheritedPreviewUrl) {
                preview.src = row.dataset.imageInheritedPreviewUrl;
                preview.hidden = false;
            }
            if (file) file.textContent = row.dataset.imageInheritedFileName || (row.dataset.imageInheritedMissing === "true" ? "Inherited image is missing." : "No image configured.");
            if (imageTarget) imageTarget.hidden = false;
        } else if (row?.dataset?.inheritedHtml) {
            if (html) { updateHtmlPreview(html, row.dataset.inheritedHtml); html.hidden = false; }
        } else if (row?.dataset?.valueType === "longstring" || row?.dataset?.valueType === "emailtemplate") {
            if (text) { text.textContent = row.dataset.inheritedValue || "Blank"; text.hidden = false; }
        } else if (friendly) {
            friendly.textContent = row.dataset.inheritedSummary || displayValue(row, row.dataset.inheritedValue, true);
            friendly.hidden = false;
        }

        revertDialog._row = row;
        revertDialog._trigger = trigger || controls(row, ".setting-revert");
        revertDialog.showModal();
        revertDialog.querySelector?.("[data-revert-keep]")?.focus?.();
        return true;
    }

    function closeRevertDialog(confirm = false) {
        if (!revertDialog) return;
        const row = revertDialog._row;
        const trigger = revertDialog._trigger;
        if (revertDialog.open) revertDialog.close();
        if (confirm && row?._applyRevert) {
            row._applyRevert();
            focusAfterEdit(row);
        } else {
            trigger?.focus?.();
        }
        revertDialog._row = null;
        revertDialog._trigger = null;
    }

    // Wait for native focus scrolling and pointer activation before measuring the sticky bar.
    editor?.addEventListener("focusin", ({ target }) => requestAnimationFrame(() => {
        const actions = editor.querySelector(".settings-actions");
        if (document.activeElement !== target || actions.hidden || actions.contains(target) || target.matches(":active")) return;
        const margin = 16;
        const rect = target.getBoundingClientRect();
        const bottom = Math.min(window.innerHeight, actions.getBoundingClientRect().top) - margin;
        const delta = rect.top < margin || rect.height > bottom - margin ? rect.top - margin : Math.max(0, rect.bottom - bottom);
        if (delta) window.scrollBy({ top: delta, behavior: "instant" });
    }));

    function updatePendingActions(settingsForm = editor) {
        if (!settingsForm) return;
        const actions = settingsForm.querySelector?.(".settings-actions");
        if (!actions) return;
        const count = settingsForm.querySelectorAll?.('.setting-row[data-dirty="true"]')?.length || 0;
        actions.hidden = count === 0;
        const status = actions.querySelector?.(".pending-changes-status");
        if (status) status.textContent = count === 0 ? "" : `${count} ${count === 1 ? "change" : "changes"} unsaved in this browser`;
        actions.querySelectorAll?.("[data-label-template]")?.forEach((button) => {
            button.textContent = button.dataset.labelTemplate.replace("{count}", count).replace("{noun}", count === 1 ? "change" : "changes");
        });
        if (statusFilter?.value === "unsaved") applyFilters();
    }

    function updateStandardRow(row, settingsForm = editor, options = {}) {
        const state = proposedState(row);
        const baseline = baselineState(row);
        const dirty = !sameState(row, state, baseline);
        row.dataset.dirty = dirty.toString();
        setBindingEnabled(row, dirty, state);
        updateEditorAvailability(row, state);
        updateIdleSurface(row, state);
        const change = controls(row, ".setting-change");
        const apply = controls(row, ".setting-apply");
        const cancel = controls(row, ".setting-cancel");
        const revert = controls(row, ".setting-revert");
        const scopeStatus = controls(row, ".setting-scope-status");
        if (change) change.hidden = Boolean(state.editing);
        if (apply) apply.hidden = !state.editing;
        if (cancel) cancel.hidden = !state.editing;
        if (revert) {
            const canRevert = !state.editing && state.mode === "customize" && (baseline.mode === "customize" || dirty);
            revert.hidden = !canRevert;
        }
        if (scopeStatus) scopeStatus.textContent = state.editing ? "Editing" : dirty ? "Unsaved in this browser" : row._settingsScopeCleanStatus || "";
        if (dirty) {
            renderBrowserPendingSummary(row, state);
        } else {
            const clean = row._settingsCleanPresentation;
            const summary = controls(row, ".summary-value");
            const status = controls(row, ".setting-status > span") || controls(row, ".setting-status");
            if (summary && clean) {
                summary.textContent = clean.summary;
                if (clean.title === null || clean.title === undefined) summary.removeAttribute?.("title");
                else summary.setAttribute?.("title", clean.title);
            }
            if (status && clean) status.textContent = clean.status;
        }
        if (options.updateActions !== false) updatePendingActions(settingsForm);
        return dirty;
    }

    function syncBlockingStatus(settingsForm = editor, status = statusRegion) {
        if (!status) return;
        if (hasImageUpload(settingsForm)) {
            status.textContent = imageUploadBlockedMessage;
            status.dataset.statusKind = "blocking";
            status.hidden = false;
            return "upload";
        }
        if (status.dataset?.statusKind === "blocking") {
            delete status.dataset.statusKind;
            status.hidden = true;
            status.textContent = "";
        }
    }

    function initializeStandardRow(row, settingsForm) {
        const summary = controls(row, ".summary-value");
        const status = controls(row, ".setting-status > span") || controls(row, ".setting-status");
        const scopeStatus = controls(row, ".setting-scope-status");
        const initialValues = valueControls(row);
        row._settingsCleanPresentation = { summary: summary?.textContent || "", title: summary?.getAttribute?.("title"), status: status?.textContent || "" };
        row._settingsScopeCleanStatus = scopeStatus?.textContent || row._settingsCleanPresentation.status;
        ensureEditorState(row);

        const change = controls(row, ".setting-change");
        const apply = controls(row, ".setting-apply");
        const cancel = controls(row, ".setting-cancel");
        const revert = controls(row, ".setting-revert");

        // Single-line inputs remove line breaks, and email and URL inputs trim
        // whitespace. Compare with what the browser actually accepted on Change.
        let initialEditorValue;

        function updateEditBuffer() {
            const state = ensureEditorState(row);
            if (!state.editing) return;
            // Incomplete numeric input can report an empty value until it parses.
            state.editModified = initialValues.some(control => control.validity?.badInput) || editorValue(row) !== initialEditorValue;
            updateEditorAvailability(row, state);
        }

        function beginEdit() {
            const state = ensureEditorState(row);
            if (state.editing) return;
            state.editing = true;
            state.editModified = false;
            if (row.dataset?.sensitive === "true") {
                setEditorValue(row, "");
                resetSensitiveEditor(row);
            } else setEditorValue(row, state.value);
            initialEditorValue = editorValue(row);
            updateStandardRow(row, settingsForm);
            (valueControls(row)[0] || controls(row, ".ip-prefix-input"))?.focus?.();
        }

        function validateEditor() {
            const controlsToValidate = valueControls(row).filter((control) => !control.disabled);
            const invalid = controlsToValidate.find((control) => typeof control.checkValidity === "function" && !control.checkValidity());
            if (invalid) { invalid.reportValidity?.(); return false; }
            return true;
        }

        function discardEdit() {
            const state = ensureEditorState(row);
            if (!state.editing) return;
            state.editing = false;
            state.editModified = false;
            if (row.dataset?.sensitive === "true") resetSensitiveEditor(row);
            else setEditorValue(row, state.value);
            updateStandardRow(row, settingsForm);
            focusAfterEdit(row);
        }

        function applyEdit() {
            const state = ensureEditorState(row);
            if (!state.editing || !validateEditor()) return false;
            const value = editorValue(row);
            if (row.dataset?.sensitive === "true" && !value) {
                discardEdit();
                return true;
            }
            state.mode = "customize";
            if (value !== initialEditorValue) state.value = normalizeValue(row, value);
            state.editing = false;
            state.editModified = false;
            if (row.dataset?.sensitive === "true") resetSensitiveEditor(row);
            else setEditorValue(row, state.value);
            updateStandardRow(row, settingsForm);
            focusAfterEdit(row);
            return true;
        }

        change?.addEventListener("click", beginEdit);
        apply?.addEventListener("click", applyEdit);
        cancel?.addEventListener("click", () => openEditCancelDialog(row, cancel, discardEdit));
        row._applyRevert = () => {
            const state = ensureEditorState(row);
            state.mode = "inherit";
            state.value = row.dataset?.sensitive === "true" ? "" : sourceValue(row, row.dataset.inheritedValue);
            state.editing = false;
            state.editModified = false;
            setEditorValue(row, state.value);
            if (row.dataset?.sensitive === "true") resetSensitiveEditor(row);
            updateStandardRow(row, settingsForm);
        };
        revert?.addEventListener("click", (event) => openRevertDialog(row, event.currentTarget));

        initialValues.forEach((value) => {
            value.addEventListener("input", updateEditBuffer);
            value.addEventListener("change", updateEditBuffer);
        });
        const reveal = controls(row, ".reveal-secret");
        reveal?.addEventListener("click", () => {
            const value = valueControls(row)[0];
            if (!value) return;
            const revealing = value.type === "password";
            value.type = revealing ? "text" : "password";
            reveal.setAttribute("aria-expanded", revealing.toString());
            reveal.textContent = revealing ? "Hide secret" : "Reveal secret";
            reveal.setAttribute("aria-label", `${revealing ? "Hide" : "Reveal"} ${row.dataset.displayName || "secret"}`);
        });

        const prefixEditor = controls(row, "[data-ip-prefix-editor]");
        const addPrefix = controls(row, ".ip-prefix-add");
        const createPrefixRow = (initialValue = "") => {
            const wrapper = document.createElement("div");
            wrapper.className = "ip-prefix-row";
            const input = document.createElement("input");
            input.className = "ip-prefix-input";
            input.type = "text";
            input.value = initialValue;
            input.setAttribute("aria-label", "On-site IP prefix");
            const remove = document.createElement("button");
            remove.type = "button";
            remove.className = "ip-prefix-remove";
            remove.textContent = "Remove";
            wrapper.append(input, remove);
            input.addEventListener("input", updateEditBuffer);
            input.addEventListener("change", updateEditBuffer);
            remove.addEventListener("click", () => {
                if (remove.disabled) return;
                const next = controls(wrapper.nextElementSibling, ".ip-prefix-input") || controls(wrapper.previousElementSibling, ".ip-prefix-input") || addPrefix;
                wrapper.remove();
                updateEditBuffer();
                next.focus();
            });
            return wrapper;
        };
        row._createPrefixRow = createPrefixRow;
        addPrefix?.addEventListener("click", () => {
            if (addPrefix.disabled) return;
            const wrapper = createPrefixRow();
            prefixEditor?.insertBefore(wrapper, addPrefix);
            wrapper.children?.[0]?.focus?.();
            updateEditBuffer();
        });

        row._discardPendingChange = (options = {}) => {
            const baseline = baselineState(row);
            const state = ensureEditorState(row);
            state.mode = baseline.mode;
            state.value = baseline.mode === "customize" ? baseline.value : sourceValue(row, row.dataset.inheritedValue);
            state.editing = false;
            state.editModified = false;
            if (row.dataset?.sensitive === "true") resetSensitiveEditor(row);
            else setEditorValue(row, state.value);
            updateStandardRow(row, settingsForm, options);
        };
        updateStandardRow(row, settingsForm);
    }

    function initializeImageRow(row, settingsForm) {
        const activeForm = settingsForm || editor;
        const chooseAnother = controls(row, ".image-choose-another");
        const change = controls(row, ".setting-change");
        const apply = controls(row, ".setting-apply");
        const cancel = controls(row, ".setting-cancel");
        const revert = controls(row, ".setting-revert");
        const imageFile = controls(row, ".image-file");
        const pending = controls(row, ".image-pending") || controls(row, ".image-browser-pending");
        const pendingPreview = controls(pending, ".image-pending-preview") || controls(pending, "img");
        const pendingFileName = controls(pending, ".image-pending-file-name");
        const uploadStatus = controls(pending, ".image-upload-status");
        const summary = controls(row, ".summary-value");
        const rowStatus = controls(row, ".setting-status > span") || controls(row, ".setting-status");
        const scopeStatus = controls(row, ".setting-scope-status");
        const idleSurface = controls(row, "[data-idle-surface]");
        const editorSurface = controls(row, "[data-editor-surface]");
        const clean = { summary: summary?.textContent || "", title: summary?.getAttribute?.("title"), status: rowStatus?.textContent || "" };
        const baseline = {
            ...baselineState(row),
            fileName: row.dataset.imageIdleFileName,
            previewUrl: row.dataset.imageIdlePreviewUrl,
            missing: row.dataset.imageIdleMissing === "true"
        };
        let applied = baseline;
        let editing = false;
        let staged = null;
        let upload = null;
        let uploadError = "";

        function releasePreview(image) {
            if (image?.previewUrl?.startsWith("blob:")) globalThis.URL.revokeObjectURL(image.previewUrl);
        }

        row._settingsProposedState = () => applied;

        function renderImageIdle() {
            const card = controls(idleSurface, "[data-idle-image-card]");
            if (!card) return;
            const preview = controls(card, "[data-idle-image-preview]");
            const file = controls(card, "[data-idle-image-file]");
            const message = controls(card, "[data-idle-image-message]");
            const inherited = applied.mode === "inherit";
            const hasInherited = row.dataset.hasInherited === "true";
            const previewUrl = inherited ? row.dataset.imageInheritedPreviewUrl : applied.previewUrl;
            const fileName = inherited ? row.dataset.imageInheritedFileName : applied.fileName;
            const missing = inherited ? row.dataset.imageInheritedMissing === "true" : applied.missing;
            const messageText = inherited
                ? missing ? "The inherited uploaded image is missing." : hasInherited ? "Use inherited image." : "No image will be configured."
                : missing ? "The configured uploaded image is missing." : hasInherited ? "No image configured." : "Not configured";
            if (preview) {
                preview.hidden = !previewUrl;
                if (previewUrl) preview.src = previewUrl;
                else preview.removeAttribute?.("src");
            }
            if (file) { file.hidden = !fileName; file.textContent = fileName || ""; }
            if (message) {
                message.hidden = Boolean(previewUrl || fileName) && !missing;
                message.textContent = messageText;
            }
        }

        function renderPending() {
            if (!pending) return;
            const selection = upload || staged;
            pending.hidden = !selection && !uploadError;
            if (pendingPreview) {
                pendingPreview.hidden = !selection?.previewUrl;
                if (selection?.previewUrl) pendingPreview.src = selection.previewUrl;
                else pendingPreview.removeAttribute?.("src");
            }
            if (pendingFileName) pendingFileName.textContent = selection?.fileName || "";
            if (uploadStatus) {
                uploadStatus.textContent = upload ? "Uploading image…" : uploadError || (staged ? `${staged.fileName} is ready to save.` : "");
                uploadStatus.classList?.toggle?.("image-upload-error", Boolean(uploadError));
            }
            if (chooseAnother) chooseAnother.textContent = selection ? "Choose another image" : "Choose image";
        }

        function renderImage(options = {}) {
            const state = applied;
            const dirty = !sameState(row, state, baseline);
            row.dataset.dirty = dirty.toString();
            row.dataset.editing = editing ? "true" : "false";
            row.dataset.editModified = upload || staged || uploadError ? "true" : "false";
            if (upload) row.dataset.imageUploading = "true";
            else delete row.dataset.imageUploading;
            if (idleSurface) idleSurface.hidden = editing;
            if (editorSurface) editorSurface.hidden = !editing;
            renderImageIdle();
            if (imageFile) imageFile.disabled = !editing;
            setBindingEnabled(row, dirty, state);
            if (dirty) {
                const pendingText = state.operation === "RemoveOverride"
                    ? (row.dataset.hasInherited === "true" ? "Use inherited image" : "Remove customization")
                    : applied.fileName || "new image";
                if (summary) { summary.textContent = `Unsaved: ${pendingText}`; summary.setAttribute?.("title", summary.textContent); }
                if (rowStatus) rowStatus.textContent = "Unsaved in this browser";
            } else {
                if (summary) { summary.textContent = clean.summary; clean.title === null ? summary.removeAttribute?.("title") : summary.setAttribute?.("title", clean.title); }
                if (rowStatus) rowStatus.textContent = clean.status;
            }
            if (scopeStatus) scopeStatus.textContent = editing ? "Editing" : dirty ? "Unsaved in this browser" : clean.status;
            if (change) change.hidden = editing;
            if (apply) apply.hidden = !editing;
            if (cancel) cancel.hidden = !editing;
            if (revert) revert.hidden = editing || !(state.mode === "customize" && (baseline.mode === "customize" || dirty));
            if (options.updateActions !== false) updatePendingActions(activeForm);
            syncBlockingStatus(activeForm);
            renderPending();
        }

        function finishEdit(next, options) {
            if (applied !== next) releasePreview(applied);
            if (staged !== next) releasePreview(staged);
            releasePreview(upload);
            applied = next;
            upload = staged = null;
            uploadError = "";
            editing = false;
            renderImage(options);
        }

        function beginImageEdit() {
            if (editing) return;
            editing = true;
            renderImage();
            chooseAnother?.focus?.();
            imageFile?.click?.();
        }

        function applyImageEdit() {
            if (!editing || upload || (uploadError && !staged)) return;
            finishEdit(staged || applied);
            focusAfterEdit(row);
        }

        function discardImageEdit() {
            finishEdit(applied);
            focusAfterEdit(row);
        }

        async function uploadImage(file) {
            if (!editing || !imageFile?.dataset.uploadUrl || !file) return;
            releasePreview(upload);
            const request = { fileName: file.name, previewUrl: globalThis.URL?.createObjectURL?.(file) || "" };
            upload = request;
            uploadError = "";
            renderImage();

            const payload = new FormData();
            payload.append("file", file, file.name);
            const token = activeForm?.querySelector?.('input[name="__RequestVerificationToken"]');
            const organization = activeForm?.querySelector?.('input[name="OrganizationId"]');
            const formCode = activeForm?.querySelector?.('input[name="FormCode"]');
            if (token) payload.append("__RequestVerificationToken", token.value);
            if (organization) payload.append("organizationId", organization.value);
            if (formCode) payload.append("formCode", formCode.value);
            try {
                const response = await fetch(imageFile.dataset.uploadUrl, { method: "POST", body: payload });
                if (upload !== request) return;
                const result = await response.json().catch(() => null);
                if (upload !== request) return;
                const assetId = Number(result?.assetId);
                if (!response.ok || !Number.isInteger(assetId) || assetId <= 0) throw new Error(result?.error || "The image could not be uploaded.");

                releasePreview(staged);
                if (result.previewUrl) releasePreview(request);
                staged = {
                    mode: "customize", operation: "Upsert", value: String(assetId),
                    fileName: result.fileName || file.name, previewUrl: result.previewUrl || request.previewUrl
                };
            } catch (error) {
                if (upload !== request) return;
                releasePreview(request);
                uploadError = staged
                    ? `The replacement could not be uploaded; ${staged.fileName} remains selected.`
                    : error.message || "The image could not be uploaded.";
            }
            upload = null;
            renderImage();
        }

        change?.addEventListener("click", beginImageEdit);
        apply?.addEventListener("click", applyImageEdit);
        cancel?.addEventListener("click", () => openEditCancelDialog(row, cancel, discardImageEdit));
        row._applyRevert = () => finishEdit({ mode: "inherit", operation: "RemoveOverride", value: "" });
        revert?.addEventListener("click", (event) => openRevertDialog(row, event.currentTarget));
        chooseAnother?.addEventListener("click", () => imageFile?.click?.());
        imageFile?.addEventListener("change", () => {
            const selected = imageFile.files?.[0];
            imageFile.value = "";
            if (selected) uploadImage(selected);
        });
        row._discardPendingChange = options => finishEdit(baseline, options);
        renderImage();
    }

    function initializeRow(row, settingsForm) {
        // A server-open disclosure can still have its initial toggle queued.
        if (row.open) restoredSettingRows.add(row);
        if (typeof row.addEventListener === "function") row.addEventListener("toggle", () => handleSettingRowToggle(row));
        if (row.dataset?.valueType === "image") initializeImageRow(row, settingsForm);
        else initializeStandardRow(row, settingsForm);
    }

    document.querySelectorAll(".setting-row").forEach((row) => initializeRow(row, editor));

    function imageUploadRows(settingsForm = editor) {
        return [...(settingsForm?.querySelectorAll?.('.setting-row[data-image-uploading="true"]') || [])];
    }

    function hasImageUpload(settingsForm = editor) {
        return imageUploadRows(settingsForm).length > 0;
    }

    function browserWorkRows(settingsForm = editor) {
        return new Set([
            ...(settingsForm?.querySelectorAll?.('.setting-row[data-dirty="true"]') || []),
            ...(settingsForm?.querySelectorAll?.('.setting-row[data-edit-modified="true"]') || [])
        ]);
    }

    function blockActiveEdit(settingsForm, status = statusRegion) {
        if (!hasImageUpload(settingsForm)) {
            syncBlockingStatus(settingsForm, status);
            return false;
        }
        syncBlockingStatus(settingsForm, status);
        const row = imageUploadRows(settingsForm)[0];
        row?.setAttribute?.("open", "");
        row?.closest?.(".setting-category, .dynamic-settings")?.setAttribute?.("open", "");
        (row?.querySelector?.(".image-choose-another") || row?.querySelector?.(".image-upload-trigger"))?.focus?.();
        return true;
    }

    function reviewLiveSummary(row) {
        if (row?.dataset?.liveSummary) return row.dataset.liveSummary;
        return row?.dataset?.sensitive === "true" && row?.dataset?.liveState !== "notset"
            ? "Configured"
            : "Not configured";
    }

    function reviewProposedSummary(row, { value, operation, fileName }) {
        if (operation === "RemoveOverride") {
            const source = row.dataset.inheritedSource || "the inherited scope";
            if (row.dataset.valueType === "image") {
                if (row.dataset.hasInherited !== "true") return "No configured image";
                const warning = row.dataset.imageInheritedMissing === "true" ? " (image currently missing)" : "";
                return `Use inherited image from ${source}${warning}`;
            }
            if (row?.dataset?.hasInherited === "true") {
                const inherited = row.dataset.sensitive === "true" ? "" : row.dataset.inheritedSummary;
                return inherited ? `Use ${inherited} from ${source}` : `Use inherited value from ${source}`;
            }
            return "Remove customization; no inherited value configured";
        }
        if (row?.dataset?.valueType === "image") {
            return fileName || "Uploaded image";
        }
        const summary = safeBrowserSummary(row, value, operation);
        return row?.dataset?.baselineMode === "inherit" && row?.dataset?.sensitive !== "true" ? `Customize here: ${summary}` : summary;
    }

    function appendReviewRow(tbody, row, state) {
        const tr = document.createElement("tr");
        const heading = document.createElement("th");
        heading.scope = "row";
        heading.textContent = row.dataset.displayName || "Setting";
        const live = document.createElement("td");
        live.className = "review-baseline-column";
        live.textContent = reviewLiveSummary(row);
        const proposed = document.createElement("td");
        proposed.className = "review-pending-column";
        proposed.textContent = reviewProposedSummary(row, state);
        tr.append(heading, live, proposed);
        tbody.append(tr);
    }

    function populateReviewTable(settingsForm, tableOrBody, options = {}) {
        const tbody = tableOrBody?.tagName?.toLowerCase() === "tbody" ? tableOrBody : tableOrBody?.querySelector?.("tbody") || tableOrBody;
        tbody?.replaceChildren?.();
        let valid = true;
        settingsForm?.querySelectorAll?.('.setting-row[data-dirty="true"]')?.forEach((row) => {
            const state = proposedState(row);
            if (row.dataset.valueType === "image" && state.operation === "Upsert" && (!Number.isInteger(Number(state.value)) || Number(state.value) <= 0)) {
                if (options.validateImages !== false) {
                    valid = false;
                    return;
                }
            }
            appendReviewRow(tbody, row, state);
        });
        return valid;
    }

    function setReviewDialogMode(mode, count, trigger) {
        if (!reviewDialog) return;
        const reviewOnly = mode === "review";
        reviewDialog.dataset.reviewMode = reviewOnly ? "browser" : "save";
        reviewDialog._trigger = trigger;
        const title = reviewDialog.querySelector("#save-confirm-title");
        const confirm = reviewDialog.querySelector("#confirm-save");
        const close = reviewDialog.querySelector("#cancel-save");
        const saveContext = reviewDialog.querySelector("[data-save-review-context]");
        const browserContext = reviewDialog.querySelector("[data-browser-review-context]");
        const proposedHeading = reviewDialog.querySelector(".review-pending-column[scope='col']");
        const caption = reviewDialog.querySelector("caption");
        if (title) title.textContent = reviewOnly
            ? `Review ${count} ${count === 1 ? "change" : "changes"}`
            : trigger?.dataset?.reviewTitle || "Review changes";
        if (confirm) {
            confirm.hidden = reviewOnly;
            if (!reviewOnly) confirm.textContent = trigger?.dataset?.confirmLabel || "Save changes";
        }
        if (close) close.textContent = reviewOnly ? "Close" : "Cancel";
        if (saveContext) saveContext.hidden = reviewOnly;
        if (browserContext) browserContext.hidden = !reviewOnly;
        if (proposedHeading) proposedHeading.textContent = "Proposed";
        if (caption) caption.textContent = reviewOnly ? "Browser-pending setting changes" : "Pending setting changes";
    }

    function reviewPendingChanges(event) {
        const table = reviewDialog?.querySelector(".review-table");
        if (!table) return false;
        populateReviewTable(editor, table, { validateImages: false });
        const count = table.querySelector?.("tbody")?.children?.length || 0;
        if (!count) return false;
        setReviewDialogMode("review", count, event?.currentTarget || document.querySelector("[data-review-pending]"));
        return showModal(reviewDialog, "#cancel-save");
    }

    function ensureSettingVisible(row, options = {}) {
        if (!row?.open || row.hidden) return false;
        const category = row.closest?.(".setting-category, .dynamic-settings");
        if (category?.hidden) return false;
        const rect = row.getBoundingClientRect?.();
        const viewportHeight = globalThis.innerHeight || document.documentElement?.clientHeight || 0;
        if (!rect || !Number.isFinite(rect.top) || !Number.isFinite(rect.bottom) || !viewportHeight) return false;
        const margin = Number.isFinite(options.margin) ? options.margin : 32;
        const topMargin = Number.isFinite(options.topMargin) ? options.topMargin : margin;
        const bottomMargin = Number.isFinite(options.bottomMargin) ? options.bottomMargin : margin;
        const availableHeight = viewportHeight - topMargin - bottomMargin;
        const drawerHeight = rect.bottom - rect.top;
        let scrollDelta = 0;
        if (drawerHeight > availableHeight) {
            if (rect.top !== topMargin) scrollDelta = rect.top - topMargin;
        } else {
            const bottomOverflow = rect.bottom + bottomMargin - viewportHeight;
            if (bottomOverflow > 0) scrollDelta = bottomOverflow;
            else if (rect.top < topMargin) scrollDelta = rect.top - topMargin;
        }
        if (!scrollDelta) return false;
        const behavior = options.behavior || (globalThis.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ? "auto" : "smooth");
        globalThis.scrollBy?.({ top: scrollDelta, left: 0, behavior });
        return true;
    }

    function scrollOpenedSettingIntoView(row) {
        if (!row?.open) return;
        const schedule = globalThis.requestAnimationFrame || ((callback) => callback());
        schedule(() => { if (row.open) ensureSettingVisible(row); });
    }

    function restoreOpenSettingRows(openSettingKeys) {
        const openKeys = new Set(openSettingKeys || []);
        const restoredRows = new Set();
        document.querySelectorAll(".setting-row").forEach((row) => {
            if (!openKeys.has(row.dataset?.settingKey) || typeof row.open !== "boolean") return;
            restoredRows.add(row);
            if (!row.open) { restoredSettingRows.add(row); row.open = true; }
            const category = row.closest?.(".setting-category, .dynamic-settings");
            category?.setAttribute?.("open", "");
            if (category) category.open = true;
        });
        return restoredRows;
    }

    function restoreLastOpenedSetting(lastOpenedSettingKey, restoredRows) {
        if (typeof lastOpenedSettingKey !== "string") return;
        const schedule = globalThis.requestAnimationFrame || ((callback) => callback());
        schedule(() => {
            const row = [...(document.querySelectorAll(".setting-row") || [])].find((candidate) => restoredRows.has(candidate) && candidate.dataset?.settingKey === lastOpenedSettingKey);
            if (row?.open && !row.hidden && !row.closest?.(".setting-category, .dynamic-settings")?.hidden) ensureSettingVisible(row, { behavior: "auto" });
        });
    }

    const categories = [...document.querySelectorAll(".setting-category, .dynamic-settings")];
    statusFilter = document.querySelector("#setting-status-filter");
    const searchRegion = document.querySelector(".settings-search");
    let preFilterDisclosure = null;

    function persistFilterState() {
        writeUiState({ search: search ? String(search.value ?? "") : "", status: statusFilter ? String(statusFilter.value || "all") : "all" });
    }

    function rowMatchesStatus(row, status) {
        switch (status) {
            case "customized": return row.dataset.liveState === "customized";
            case "inherited": return row.dataset.presentationState === "inherited" || row.dataset.liveState === "inherited";
            case "notset": return row.dataset.presentationState === "notset" || row.dataset.liveState === "notset";
            case "draft": return row.dataset.draftChange === "true";
            case "unsaved": return row.dataset.dirty === "true";
            default: return true;
        }
    }

    function applyFilters() {
        const query = search?.value.trim().toLowerCase() || "";
        const selectedStatus = statusFilter?.value || "all";
        const filtering = Boolean(query) || selectedStatus !== "all";
        if (filtering && preFilterDisclosure === null) preFilterDisclosure = new Map(categories.map((category) => [category, category.open]));
        let visible = 0;
        document.querySelectorAll(".setting-row").forEach((row) => {
            const matches = (row.dataset.search || "").includes(query) && rowMatchesStatus(row, selectedStatus);
            row.hidden = !matches;
            if (matches) visible++;
        });
        categories.forEach((category) => {
            const rows = [...(category.querySelectorAll?.(".setting-row") || [])];
            const shown = rows.filter((row) => !row.hidden);
            const count = category.querySelector?.("summary span");
            if (count) count.textContent = `(${filtering ? shown.length : rows.length})`;
            category.hidden = filtering && shown.length === 0;
            if (filtering) category.open = shown.length > 0;
        });
        if (!filtering && preFilterDisclosure !== null) {
            preFilterDisclosure.forEach((wasOpen, category) => { category.open = wasOpen; category.hidden = false; });
            preFilterDisclosure = null;
        }
        if (searchStatus) {
            const noun = visible === 1 ? "setting" : "settings";
            const empty = visible === 0 && filtering;
            searchStatus.textContent = empty
                ? query ? "No settings match the current search and status filter." : "No settings match the current status filter."
                : `${visible} ${noun} ${filtering ? "match the current search and status filter" : "shown"}.`;
            searchStatus.classList?.toggle?.("settings-filter-empty", empty);
        }
        return visible;
    }

    function restoreUiState() {
        const state = readUiState();
        if (search && typeof state.search === "string") search.value = state.search;
        if (statusFilter && typeof state.status === "string" && [...statusFilter.options].some((option) => option.value === state.status)) statusFilter.value = state.status;

        const errorRows = [...document.querySelectorAll(".setting-validation-error")].map(error => error.closest(".setting-row"));
        if (errorRows.length) {
            if (search && errorRows.some(row => !row.dataset.search.includes(search.value.trim().toLowerCase()))) search.value = "";
            if (statusFilter && errorRows.some(row => !rowMatchesStatus(row, statusFilter.value))) statusFilter.value = "all";
            persistFilterState();
        }
        applyFilters();
        const restoredRows = restoreOpenSettingRows(state.openSettingKeys);
        const summary = document.querySelector("#settings-validation-summary");
        if (errorRows.length) errorRows[0].querySelector(".setting-change").focus();
        else if (summary) summary.focus();
        else restoreLastOpenedSetting(state.lastOpenedSettingKey, restoredRows);
    }

    search?.addEventListener("input", () => { persistFilterState(); applyFilters(); });
    statusFilter?.addEventListener("change", () => { persistFilterState(); applyFilters(); });
    function reviewDraftChanges() {
        if (!statusFilter) return;
        statusFilter.value = "draft";
        persistFilterState();
        const visible = applyFilters();
        const behavior = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ? "auto" : "smooth";
        searchRegion?.scrollIntoView?.({ behavior, block: "start" });
        const firstRow = visible ? document.querySelector('.setting-row[data-draft-change="true"]:not([hidden])') : null;
        (firstRow?.querySelector?.("summary") || statusFilter || search)?.focus?.();
    }
    document.querySelector("[data-review-draft]")?.addEventListener("click", reviewDraftChanges);
    restoreUiState();

    const dirtyCount = () => editor?.querySelectorAll?.('.setting-row[data-dirty="true"]')?.length || 0;
    function unsavedMessage(count) {
        return `You have ${count} ${count === 1 ? "change" : "changes"} that ${count === 1 ? "has" : "have"} not been saved.`;
    }
    function setUnsavedDialogMode(mode, count = 0) {
        const explicit = mode === "explicit-discard";
        const title = unsavedDialog?.querySelector("#unsaved-title");
        const message = unsavedDialog?.querySelector("[data-unsaved-message]");
        const explanation = unsavedDialog?.querySelector("[data-unsaved-explanation]");
        const confirm = unsavedDialog?.querySelector("[data-guard-discard]");
        if (title) title.textContent = explicit ? "Discard unsaved changes?" : "Unsaved changes";
        if (message) message.textContent = explicit ? "This will discard changes made in this browser." : unsavedMessage(count);
        if (explanation) explanation.textContent = explicit
            ? "Changes already saved to the shared draft or live settings will not be affected."
            : "Continuing will revert changes made in this browser. Changes already saved to the shared draft or live settings will not be affected.";
        if (confirm) confirm.textContent = explicit ? `Discard ${count} browser ${count === 1 ? "change" : "changes"}` : "Discard changes and continue";
    }

    function discardPendingChanges(settingsForm = editor) {
        const work = browserWorkRows(settingsForm);
        // Also close untouched editors without counting them as changes.
        const rows = new Set([
            ...work,
            ...(settingsForm?.querySelectorAll?.('.setting-row[data-editing="true"]') || [])
        ]);
        const failures = [];
        rows.forEach((row) => {
            try {
                if (typeof row._discardPendingChange !== "function") throw new Error("This setting does not support browser discard.");
                row._discardPendingChange({ updateActions: false });
            } catch (error) {
                failures.push({ row, error });
            }
        });
        updatePendingActions(settingsForm);
        syncBlockingStatus(settingsForm);
        const remaining = browserWorkRows(settingsForm);
        for (const { row } of failures) {
            if (work.has(row)) remaining.add(row);
        }
        return { discardedCount: work.size - remaining.size, failures, remainingDirtyRows: [...remaining] };
    }

    function announceDiscardResult(result) {
        if (!statusRegion) return;
        const remaining = result.remainingDirtyRows;
        let message = `Discarded ${result.discardedCount} browser ${result.discardedCount === 1 ? "change" : "changes"}.`;
        if (remaining.length) {
            const names = remaining.map((row) => row.dataset?.displayName || row.dataset?.settingKey || "setting");
            const noun = remaining.length === 1 ? "change" : "changes";
            message += ` ${remaining.length} browser ${noun} could not be discarded (${names.join(", ")}). Reload the page before continuing.`;
        }
        statusRegion.textContent = message;
        statusRegion.hidden = false;
        statusRegion.focus?.();
    }

    function needsLiveConfirmation(targetForm, submitter) {
        if (targetForm?.dataset?.requiresLiveConfirm?.toLowerCase() === "true") return true;
        return targetForm?.matches?.("[data-preview-form]") && submitter?.name === "AllowLiveSubmission" && submitter.value === "true";
    }

    // Only a dialog click resumes a submission. Native validation or cancellation
    // can prevent the submit event, so the approval lasts only for this call.
    function submitConfirmed(dialog) {
        if (!dialog?.open) return;
        const submitter = dialog._trigger;
        const target = submitter?.form;
        if (!target) return;
        dialog.close();
        confirmedSubmission = { target, submitter };
        try {
            target.requestSubmit(submitter);
        } finally {
            confirmedSubmission = null;
        }
    }

    function showModal(owner, focusSelector) {
        if (!owner?.showModal) return false;
        owner.showModal();
        owner.querySelector?.(focusSelector)?.focus?.();
        return true;
    }

    function handleSubmit(event) {
        const target = event.currentTarget;
        const submitter = event.submitter;
        const confirmed = confirmedSubmission?.target === target && confirmedSubmission.submitter === submitter;
        if (!submitter || blockActiveEdit(editor, statusRegion)) {
            event.preventDefault();
            return;
        }

        if (target !== form || submitter?.dataset?.submitKind === "guarded") {
            if (browserWorkRows().size) {
                event.preventDefault();
                navigationGuard(() => target.requestSubmit(submitter), submitter);
            } else if (!confirmed && needsLiveConfirmation(target, submitter)) {
                event.preventDefault();
                livePreviewDialog._trigger = submitter;
                showModal(livePreviewDialog, "[data-confirm-live-preview]");
            }
            return;
        }

        if (!dirtyCount()) {
            event.preventDefault();
            if (statusRegion) { statusRegion.textContent = "No settings have changed."; statusRegion.hidden = false; }
            return;
        }
        if (submitter?.dataset?.submitKind === "draft" || confirmed) {
            // Chromium can start native navigation after a timer has already fired.
            if (event.isTrusted) saveEvent = event;
            return;
        }

        event.preventDefault();
        const table = reviewDialog?.querySelector(".review-table");
        if (!table || !populateReviewTable(editor, table)) {
            if (statusRegion) { statusRegion.textContent = "Choose a valid uploaded image before saving."; statusRegion.hidden = false; statusRegion.focus?.(); }
            return;
        }
        setReviewDialogMode("save", table.querySelector("tbody").children.length, submitter);
        showModal(reviewDialog, "#confirm-save");
    }

    // A hidden input reflects its value into HTML. Supply replacements only to the outgoing form data.
    form?.addEventListener("formdata", ({ formData }) => {
        editor.querySelectorAll('.setting-row[data-sensitive="true"][data-dirty="true"]').forEach((row) => {
            const binding = controls(row, ".setting-value-binding");
            if (formData.has(binding.name)) formData.set(binding.name, proposedState(row).value);
        });
    });
    form?.addEventListener("submit", handleSubmit);
    document.querySelectorAll("form[data-guard-action]").forEach((guardedForm) => guardedForm.addEventListener("submit", handleSubmit));
    document.querySelector("[data-review-pending]")?.addEventListener("click", reviewPendingChanges);
    document.querySelector("#confirm-save")?.addEventListener("click", () => {
        if (reviewDialog?.dataset.reviewMode === "save") submitConfirmed(reviewDialog);
    });
    document.querySelector("[data-confirm-live-preview]")?.addEventListener("click", () => submitConfirmed(livePreviewDialog));
    document.querySelector("#cancel-save")?.addEventListener("click", () => cancelWorkflowDialog(reviewDialog));

    function navigationGuard(action, trigger) {
        if (hasImageUpload()) {
            blockActiveEdit(editor, statusRegion);
            return false;
        }
        const count = browserWorkRows().size;
        if (!count) { action(); return true; }
        pendingNavigation = action;
        unsavedDialog._trigger = trigger;
        setUnsavedDialogMode("guard", count);
        showModal(unsavedDialog, '[data-dialog-cancel]');
        return false;
    }
    document.querySelectorAll(".settings-navigation a").forEach((link) => link.addEventListener("click", (event) => {
        event.preventDefault();
        navigationGuard(() => { globalThis.location.href = link.href; }, link);
    }));
    document.querySelectorAll("[data-open-dialog]").forEach((button) => button.addEventListener("click", () => navigationGuard(() => {
        const target = document.getElementById(button.dataset.openDialog);
        if (!target) return;
        target._trigger = button;
        showModal(target, "button:not([disabled])");
    }, button)));

    function cancelWorkflowDialog(owner) {
        if (!owner) return;
        if (owner.open) owner.close();
        owner._trigger?.focus?.();
        pendingNavigation = null;
    }
    function bindDialogCancellation(owner) {
        owner.addEventListener("cancel", (event) => {
            event.preventDefault();
            if (owner === revertDialog) closeRevertDialog(false);
            else if (owner === editCancelDialog) closeEditCancelDialog(false);
            else cancelWorkflowDialog(owner);
        });
    }
    document.querySelectorAll("dialog").forEach(bindDialogCancellation);
    document.querySelectorAll("[data-dialog-cancel]").forEach((button) => button.addEventListener("click", () => cancelWorkflowDialog(button.closest("dialog"))));
    document.querySelector("[data-edit-cancel-keep]")?.addEventListener("click", () => closeEditCancelDialog(false));
    document.querySelector("[data-edit-cancel-discard]")?.addEventListener("click", () => closeEditCancelDialog(true));
    document.querySelector("[data-revert-keep]")?.addEventListener("click", () => closeRevertDialog(false));
    document.querySelector("[data-revert-affirm]")?.addEventListener("click", () => closeRevertDialog(true));
    document.querySelector("[data-guard-discard]")?.addEventListener("click", () => {
        unsavedDialog.close();
        const navigate = pendingNavigation;
        pendingNavigation = null;
        const result = discardPendingChanges(editor);
        if (result.remainingDirtyRows.length || !navigate) {
            announceDiscardResult(result);
            return;
        }
        navigate();
    });
    document.querySelector("[data-discard-pending]")?.addEventListener("click", (event) => {
        const count = browserWorkRows().size;
        if (!count) return;
        pendingNavigation = null;
        unsavedDialog._trigger = event.currentTarget;
        setUnsavedDialogMode("explicit-discard", count);
        showModal(unsavedDialog, '[data-dialog-cancel]');
    });
    window.addEventListener?.("beforeunload", (event) => {
        // Consume the exemption even if the response leaves this document open (e.g. 204).
        const saving = saveEvent && !saveEvent.defaultPrevented;
        saveEvent = null;
        if (!saving && (browserWorkRows().size || hasImageUpload())) {
            event.preventDefault();
            event.returnValue = "";
        }
    });

    async function copyPreviewUrl(clipboard, value, status) {
        try { await clipboard.writeText(value); status.textContent = "Preview URL copied."; return true; }
        catch { status.textContent = "Copy failed. Select the URL and copy it manually."; return false; }
    }

    globalThis.SettingsEditor = {
        initializeStandardRow, initializeImageRow, discardPendingChanges, populateReviewTable, compactSourcePreview, sanitizeHtmlPreview
    };

    const copyButton = document.querySelector("[data-copy-preview-url]");
    copyButton?.addEventListener("click", () => copyPreviewUrl(globalThis.navigator?.clipboard, document.querySelector("#preview-url")?.value, document.querySelector("[data-copy-status]")));
    document.querySelector("#preview-url")?.addEventListener("focus", (event) => event.currentTarget.select());
})();
