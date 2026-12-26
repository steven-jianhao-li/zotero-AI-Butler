import { getString } from "../../../utils/locale";
import type { FluentMessageId } from "../../../../typings/i10n";
import { getPref, setPref } from "../../../utils/prefs";
import LLMService from "../../llmService";
import { defaultCompatibleModel } from "../../llmproviders/shared/generationParams";
import { normalizeReasoningEffortSetting } from "../../llmproviders/shared/reasoning";
import { parseCustomRequestHeaders } from "../../llmproviders/shared/requestHeaders";
import {
  LLMEndpointManager,
  type LLMEndpoint,
  type LLMEndpointProviderType,
  type LLMRoutingStrategy,
} from "../../llmEndpointManager";
import type { LLMModelInfo } from "../../llmproviders/types";
import {
  createFormGroup,
  createInput,
  createSelect,
  createStyledButton,
} from "./components";

// XUL-created nodes retain their namespace when adopted into HTML dialogs.
const HTML_NAMESPACE = "http://www.w3.org/1999/xhtml";

type EndpointPanelOptions = {
  modalHost?: HTMLElement;
  onChange?: () => void;
  showTitle?: boolean;
};

type DraftEndpoint = {
  name: string;
  providerType: LLMEndpointProviderType;
};

function doc(): Document {
  return Zotero.getMainWindow().document;
}

function t(key: FluentMessageId, args?: Record<string, unknown>): string {
  return getString(key, args ? { args } : {});
}

function endpointProviderOptions(): Array<{ value: string; label: string }> {
  return LLMEndpointManager.providerTypes().map((providerType) => ({
    value: providerType,
    label: LLMEndpointManager.providerLabel(providerType),
  }));
}

function smallMuted(text: string): HTMLElement {
  const el = doc().createElementNS(
    HTML_NAMESPACE,
    "div",
  ) as HTMLElementTagNameMap["div"];
  el.textContent = text;
  Object.assign(el.style, {
    color: "var(--ai-text-muted)",
    fontSize: "12px",
    lineHeight: "1.45",
  });
  return el;
}

function fieldDescription(text: string): string {
  return text;
}

function reasoningEffortOptions(): Array<{ value: string; label: string }> {
  return [
    { value: "default", label: t("endpoint-reasoning-default") },
    { value: "none", label: t("endpoint-reasoning-none") },
    { value: "low", label: t("endpoint-reasoning-low") },
    { value: "medium", label: t("endpoint-reasoning-medium") },
    { value: "high", label: t("endpoint-reasoning-high") },
    { value: "xhigh", label: t("endpoint-reasoning-xhigh") },
  ];
}

function localizedPdfProcessModeLabel(mode: string): string {
  if (mode === "text") return t("endpoint-pdf-text-short");
  if (mode === "mineru") return t("endpoint-pdf-mineru-short");
  return t("endpoint-pdf-base64-short");
}

function pdfProcessModeOptions(): Array<{ value: string; label: string }> {
  const globalLabel = localizedPdfProcessModeLabel(
    LLMEndpointManager.getGlobalPdfProcessMode(),
  );
  return [
    { value: "global", label: t("endpoint-pdf-global", { mode: globalLabel }) },
    { value: "base64", label: t("endpoint-pdf-base64") },
    { value: "text", label: t("endpoint-pdf-text") },
    { value: "mineru", label: t("endpoint-pdf-mineru") },
  ];
}

function endpointSupportsReasoningEffort(endpoint: LLMEndpoint): boolean {
  return (
    endpoint.providerType === "openai" ||
    endpoint.providerType === "openai-compat" ||
    endpoint.providerType === "openrouter"
  );
}

export class EndpointSettingsPanel {
  private root: HTMLElement;
  private endpoints: LLMEndpoint[];
  private expandedEndpointIds = new Set<string>();
  private options: EndpointPanelOptions;

  constructor(options: EndpointPanelOptions = {}) {
    this.options = options;
    this.root = doc().createElementNS(
      HTML_NAMESPACE,
      "section",
    ) as HTMLElementTagNameMap["section"];
    this.root.id = "ai-butler-endpoint-settings-panel";
    this.endpoints = LLMEndpointManager.getEndpoints();
    this.render();
  }

  getElement(): HTMLElement {
    return this.root;
  }

  private persist(): void {
    LLMEndpointManager.saveEndpoints(this.endpoints);
    this.options.onChange?.();
  }

  private rerender(): void {
    this.endpoints = LLMEndpointManager.getEndpoints();
    this.render();
  }

  private isNameUnique(name: string, currentId?: string): boolean {
    const normalized = name.trim().toLowerCase();
    if (!normalized) return false;
    return !this.endpoints.some(
      (endpoint) =>
        endpoint.id !== currentId &&
        endpoint.name.trim().toLowerCase() === normalized,
    );
  }

  private render(): void {
    const document = doc();
    this.root.innerHTML = "";
    Object.assign(this.root.style, {
      maxWidth: "800px",
      marginBottom: "28px",
      boxSizing: "border-box",
    });

    const header = document.createElementNS(
      HTML_NAMESPACE,
      "div",
    ) as HTMLElementTagNameMap["div"];
    Object.assign(header.style, {
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      gap: "12px",
      marginBottom: "14px",
      flexWrap: "wrap",
    });

    if (this.options.showTitle !== false) {
      const titleWrap = document.createElementNS(
        HTML_NAMESPACE,
        "div",
      ) as HTMLElementTagNameMap["div"];
      const title = document.createElementNS(
        HTML_NAMESPACE,
        "h3",
      ) as HTMLElementTagNameMap["h3"];
      title.textContent = t("endpoint-panel-title");
      Object.assign(title.style, {
        margin: "0 0 4px 0",
        color: "#59c0bc",
        fontSize: "18px",
        borderBottom: "2px solid #59c0bc",
        paddingBottom: "8px",
      });
      titleWrap.appendChild(title);
      titleWrap.appendChild(smallMuted(t("endpoint-panel-description")));
      header.appendChild(titleWrap);
    } else {
      header.style.justifyContent = "flex-end";
    }

    const addButton = createStyledButton(
      t("endpoint-add-provider"),
      "#59c0bc",
      "small",
    );
    addButton.id = "ai-butler-add-endpoint-button";
    addButton.addEventListener("click", () => this.openAddEndpointDialog());

    header.appendChild(addButton);
    this.root.appendChild(header);

    const list = document.createElementNS(
      HTML_NAMESPACE,
      "div",
    ) as HTMLElementTagNameMap["div"];
    Object.assign(list.style, {
      display: "flex",
      flexDirection: "column",
      gap: "12px",
      marginTop: "16px",
      marginBottom: "18px",
    });

    this.endpoints.forEach((endpoint, index) => {
      list.appendChild(this.renderEndpointCard(endpoint, index));
    });

    this.root.appendChild(list);
    this.root.appendChild(this.renderRoutingControls());
    this.root.appendChild(this.renderMultiModelControls());
  }

  private renderRoutingControls(): HTMLElement {
    const document = doc();
    const panel = document.createElementNS(
      HTML_NAMESPACE,
      "div",
    ) as HTMLElementTagNameMap["div"];
    Object.assign(panel.style, {
      marginTop: "18px",
    });

    const strategy = LLMEndpointManager.getRoutingStrategy();
    const strategySelect = createSelect(
      "llmRoutingStrategy",
      [
        {
          value: "priority",
          label: t("endpoint-routing-priority"),
        },
        { value: "roundRobin", label: t("endpoint-routing-round-robin") },
      ],
      strategy,
      (value) => {
        LLMEndpointManager.setRoutingStrategy(value as LLMRoutingStrategy);
      },
    );
    panel.appendChild(
      createFormGroup(
        t("endpoint-routing-strategy"),
        strategySelect,
        t("endpoint-routing-help"),
      ),
    );

    const retryInput = createInput(
      "maxApiSwitchCount",
      "number",
      String(getPref("maxApiSwitchCount" as any) || "3"),
      "3",
    );
    retryInput.min = "1";
    retryInput.addEventListener("change", () => {
      const value = Math.max(1, parseInt(retryInput.value || "3", 10) || 3);
      retryInput.value = String(value);
      setPref("maxApiSwitchCount" as any, String(value));
    });
    Object.assign(retryInput.style, {
      width: "180px",
      flex: "0 0 180px",
    });
    panel.appendChild(
      createFormGroup(
        t("endpoint-max-api-switch"),
        retryInput,
        t("endpoint-max-api-switch-help"),
      ),
    );

    return panel;
  }

  private renderMultiModelControls(): HTMLElement {
    const document = doc();
    const box = document.createElementNS(
      HTML_NAMESPACE,
      "div",
    ) as HTMLElementTagNameMap["div"];
    const enabled = LLMEndpointManager.isMultiModelSummaryEnabled();
    const selectedIds = new Set(
      LLMEndpointManager.getMultiModelSummaryEndpointIds(),
    );
    const enabledEndpoints = this.endpoints.filter(
      (endpoint) => endpoint.enabled,
    );
    const selectedCount = this.endpoints.filter(
      (endpoint) => endpoint.enabled && selectedIds.has(endpoint.id),
    ).length;

    Object.assign(box.style, {
      marginTop: "18px",
      marginBottom: "12px",
      padding: "14px",
      border: enabled
        ? "1px solid rgba(89, 192, 188, 0.55)"
        : "1px solid var(--ai-border)",
      borderRadius: "8px",
      background: enabled ? "rgba(89, 192, 188, 0.08)" : "var(--ai-surface)",
      boxSizing: "border-box",
    });

    const header = document.createElementNS(
      HTML_NAMESPACE,
      "div",
    ) as HTMLElementTagNameMap["div"];
    Object.assign(header.style, {
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      gap: "12px",
      marginBottom: "10px",
      flexWrap: "wrap",
    });

    const titleWrap = document.createElementNS(
      HTML_NAMESPACE,
      "div",
    ) as HTMLElementTagNameMap["div"];
    const titleRow = document.createElementNS(
      HTML_NAMESPACE,
      "div",
    ) as HTMLElementTagNameMap["div"];
    Object.assign(titleRow.style, {
      display: "flex",
      alignItems: "center",
      gap: "8px",
      flexWrap: "wrap",
    });
    const title = document.createElementNS(
      HTML_NAMESPACE,
      "div",
    ) as HTMLElementTagNameMap["div"];
    title.textContent = t("endpoint-multi-summary-title");
    Object.assign(title.style, {
      color: "var(--ai-text)",
      fontSize: "15px",
      fontWeight: "700",
    });
    const badge = document.createElementNS(
      HTML_NAMESPACE,
      "span",
    ) as HTMLElementTagNameMap["span"];
    badge.textContent = enabled
      ? t("endpoint-multi-summary-selected", { count: selectedCount })
      : t("endpoint-disabled");
    Object.assign(badge.style, {
      padding: "2px 8px",
      borderRadius: "999px",
      background: enabled
        ? "rgba(89, 192, 188, 0.14)"
        : "rgba(128, 128, 128, 0.12)",
      color: enabled ? "#2f8f8b" : "var(--ai-text-muted)",
      fontSize: "12px",
      lineHeight: "1.4",
    });
    titleRow.appendChild(title);
    titleRow.appendChild(badge);
    titleWrap.appendChild(titleRow);
    titleWrap.appendChild(smallMuted(t("endpoint-multi-summary-help")));
    header.appendChild(titleWrap);
    header.appendChild(
      this.renderSettingSwitch(enabled, (nextEnabled) => {
        LLMEndpointManager.setMultiModelSummaryEnabled(nextEnabled);
        if (
          nextEnabled &&
          LLMEndpointManager.getMultiModelSummaryEndpoints().length === 0
        ) {
          LLMEndpointManager.setMultiModelSummaryEndpointIds(
            enabledEndpoints.map((endpoint) => endpoint.id),
          );
        }
        this.options.onChange?.();
        this.rerender();
      }),
    );
    box.appendChild(header);

    const toolbar = document.createElementNS(
      HTML_NAMESPACE,
      "div",
    ) as HTMLElementTagNameMap["div"];
    Object.assign(toolbar.style, {
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      gap: "8px",
      marginTop: "12px",
      marginBottom: "10px",
      flexWrap: "wrap",
    });
    const selectionLabel = document.createElementNS(
      HTML_NAMESPACE,
      "div",
    ) as HTMLElementTagNameMap["div"];
    selectionLabel.textContent = t("endpoint-multi-summary-select");
    Object.assign(selectionLabel.style, {
      color: "var(--ai-text)",
      fontSize: "13px",
      fontWeight: "600",
    });
    const quickActions = document.createElementNS(
      HTML_NAMESPACE,
      "div",
    ) as HTMLElementTagNameMap["div"];
    Object.assign(quickActions.style, {
      display: "flex",
      gap: "6px",
      flexWrap: "wrap",
    });
    const selectAllButton = createStyledButton(
      t("endpoint-select-all-enabled"),
      "#59c0bc",
      "small",
    );
    const clearButton = createStyledButton(
      t("endpoint-clear"),
      "#777",
      "small",
    );
    selectAllButton.addEventListener("click", () => {
      LLMEndpointManager.setMultiModelSummaryEndpointIds(
        enabledEndpoints.map((endpoint) => endpoint.id),
      );
      this.options.onChange?.();
      this.rerender();
    });
    clearButton.addEventListener("click", () => {
      LLMEndpointManager.setMultiModelSummaryEndpointIds([]);
      this.options.onChange?.();
      this.rerender();
    });
    quickActions.appendChild(selectAllButton);
    quickActions.appendChild(clearButton);
    toolbar.appendChild(selectionLabel);
    toolbar.appendChild(quickActions);
    box.appendChild(toolbar);

    const endpointList = document.createElementNS(
      HTML_NAMESPACE,
      "div",
    ) as HTMLElementTagNameMap["div"];
    Object.assign(endpointList.style, {
      display: "grid",
      gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))",
      gap: "10px",
    });
    if (this.endpoints.length === 0) {
      const empty = document.createElementNS(
        HTML_NAMESPACE,
        "div",
      ) as HTMLElementTagNameMap["div"];
      empty.textContent = t("endpoint-empty");
      Object.assign(empty.style, {
        color: "var(--ai-text-muted)",
        fontSize: "12px",
        padding: "10px",
        border: "1px dashed var(--ai-border)",
        borderRadius: "6px",
      });
      endpointList.appendChild(empty);
    }
    this.endpoints.forEach((endpoint) => {
      const item = document.createElementNS(
        HTML_NAMESPACE,
        "label",
      ) as HTMLElementTagNameMap["label"];
      const checked = endpoint.enabled && selectedIds.has(endpoint.id);
      Object.assign(item.style, {
        display: "flex",
        alignItems: "flex-start",
        gap: "8px",
        padding: "10px",
        border: checked
          ? "1px solid rgba(89, 192, 188, 0.75)"
          : "1px solid var(--ai-border)",
        borderRadius: "6px",
        background: checked
          ? "rgba(89, 192, 188, 0.08)"
          : "var(--ai-surface-2)",
        color: endpoint.enabled ? "var(--ai-text)" : "var(--ai-text-muted)",
        opacity: endpoint.enabled ? "1" : "0.62",
        cursor: endpoint.enabled ? "pointer" : "not-allowed",
        boxSizing: "border-box",
      });
      const input = document.createElementNS(
        HTML_NAMESPACE,
        "input",
      ) as HTMLElementTagNameMap["input"];
      input.type = "checkbox";
      input.checked = checked;
      input.disabled = !endpoint.enabled;
      Object.assign(input.style, {
        marginTop: "3px",
        flex: "0 0 auto",
      });
      input.addEventListener("change", () => {
        const nextIds = new Set(
          LLMEndpointManager.getMultiModelSummaryEndpointIds(),
        );
        if (input.checked) nextIds.add(endpoint.id);
        else nextIds.delete(endpoint.id);
        LLMEndpointManager.setMultiModelSummaryEndpointIds([...nextIds]);
        this.options.onChange?.();
        this.rerender();
      });
      const content = document.createElementNS(
        HTML_NAMESPACE,
        "div",
      ) as HTMLElementTagNameMap["div"];
      Object.assign(content.style, {
        minWidth: "0",
        flex: "1",
      });
      const name = document.createElementNS(
        HTML_NAMESPACE,
        "div",
      ) as HTMLElementTagNameMap["div"];
      name.textContent = endpoint.name;
      Object.assign(name.style, {
        fontSize: "13px",
        fontWeight: "600",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
      });
      const detail = document.createElementNS(
        HTML_NAMESPACE,
        "div",
      ) as HTMLElementTagNameMap["div"];
      detail.textContent = t("endpoint-multi-summary-detail", {
        provider: LLMEndpointManager.providerLabel(endpoint.providerType),
        model: endpoint.model || t("endpoint-model-empty"),
        pdf: this.describeEndpointPdfMode(endpoint),
      });
      Object.assign(detail.style, {
        marginTop: "3px",
        color: "var(--ai-text-muted)",
        fontSize: "12px",
        lineHeight: "1.35",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
      });
      const state = document.createElementNS(
        HTML_NAMESPACE,
        "div",
      ) as HTMLElementTagNameMap["div"];
      state.textContent = endpoint.enabled
        ? t("endpoint-can-summary")
        : t("endpoint-disabled");
      Object.assign(state.style, {
        marginTop: "6px",
        color: endpoint.enabled ? "#4caf50" : "var(--ai-text-muted)",
        fontSize: "11px",
      });
      content.appendChild(name);
      content.appendChild(detail);
      content.appendChild(state);
      item.appendChild(input);
      item.appendChild(content);
      endpointList.appendChild(item);
    });
    box.appendChild(endpointList);

    if (enabled && selectedCount === 0) {
      const warning = document.createElementNS(
        HTML_NAMESPACE,
        "div",
      ) as HTMLElementTagNameMap["div"];
      warning.textContent = t("endpoint-multi-summary-warning");
      Object.assign(warning.style, {
        marginTop: "10px",
        color: "#f57c00",
        fontSize: "12px",
        lineHeight: "1.45",
      });
      box.appendChild(warning);
    }
    return box;
  }

  private renderSettingSwitch(
    checked: boolean,
    onChange: (checked: boolean) => void,
  ): HTMLElement {
    const document = doc();
    const button = document.createElementNS(
      HTML_NAMESPACE,
      "button",
    ) as HTMLElementTagNameMap["button"];
    button.type = "button";
    button.title = checked ? t("endpoint-enabled") : t("endpoint-off");
    Object.assign(button.style, {
      width: "50px",
      height: "26px",
      border: "none",
      borderRadius: "999px",
      padding: "3px",
      cursor: "pointer",
      background: checked ? "#4caf50" : "#bdbdbd",
      transition: "background 0.2s ease",
      flex: "0 0 auto",
    });

    const knob = document.createElementNS(
      HTML_NAMESPACE,
      "span",
    ) as HTMLElementTagNameMap["span"];
    Object.assign(knob.style, {
      display: "block",
      width: "20px",
      height: "20px",
      borderRadius: "50%",
      background: "#fff",
      transform: checked ? "translateX(24px)" : "translateX(0)",
      transition: "transform 0.2s ease",
      boxShadow: "0 1px 3px rgba(0,0,0,0.25)",
    });
    button.appendChild(knob);
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      onChange(!checked);
    });
    return button;
  }

  private renderEndpointCard(
    endpoint: LLMEndpoint,
    index: number,
  ): HTMLElement {
    const document = doc();
    const isExpanded = this.expandedEndpointIds.has(endpoint.id);
    const card = document.createElementNS(
      HTML_NAMESPACE,
      "article",
    ) as HTMLElementTagNameMap["article"];
    card.id = `endpoint-card-${endpoint.id}`;
    card.setAttribute("data-ai-butler-endpoint-name", endpoint.name || "");
    Object.assign(card.style, {
      border: "1px solid var(--ai-border)",
      borderRadius: "8px",
      background: "var(--ai-surface)",
      boxSizing: "border-box",
      overflow: isExpanded ? "visible" : "hidden",
      position: "relative",
      zIndex: isExpanded ? String(1000 - index) : "0",
    });

    const header = document.createElementNS(
      HTML_NAMESPACE,
      "div",
    ) as HTMLElementTagNameMap["div"];
    Object.assign(header.style, {
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      gap: "12px",
      padding: "12px",
      background: endpoint.enabled
        ? "rgba(76, 175, 80, 0.08)"
        : "rgba(128, 128, 128, 0.08)",
      borderBottom: isExpanded ? "1px solid var(--ai-border)" : "none",
    });

    const identity = document.createElementNS(
      HTML_NAMESPACE,
      "div",
    ) as HTMLElementTagNameMap["div"];
    Object.assign(identity.style, {
      display: "flex",
      alignItems: "center",
      gap: "10px",
      minWidth: "0",
      flex: "1",
    });
    identity.appendChild(this.renderEnableSwitch(endpoint));

    const textWrap = document.createElementNS(
      HTML_NAMESPACE,
      "div",
    ) as HTMLElementTagNameMap["div"];
    Object.assign(textWrap.style, {
      minWidth: "0",
    });
    const name = document.createElementNS(
      HTML_NAMESPACE,
      "div",
    ) as HTMLElementTagNameMap["div"];
    name.textContent = endpoint.name || t("endpoint-unnamed-provider");
    Object.assign(name.style, {
      fontWeight: "700",
      color: "var(--ai-text)",
      fontSize: "14px",
      overflow: "hidden",
      textOverflow: "ellipsis",
      whiteSpace: "nowrap",
    });
    const type = document.createElementNS(
      HTML_NAMESPACE,
      "div",
    ) as HTMLElementTagNameMap["div"];
    type.textContent = t("endpoint-card-subtitle", {
      provider: LLMEndpointManager.providerLabel(endpoint.providerType),
      pdf: this.describeEndpointPdfMode(endpoint),
    });
    Object.assign(type.style, {
      color: "var(--ai-text-muted)",
      fontSize: "12px",
      marginTop: "3px",
    });
    textWrap.appendChild(name);
    textWrap.appendChild(type);
    identity.appendChild(textWrap);
    header.appendChild(identity);

    const actions = document.createElementNS(
      HTML_NAMESPACE,
      "div",
    ) as HTMLElementTagNameMap["div"];
    Object.assign(actions.style, {
      display: "flex",
      gap: "6px",
      alignItems: "center",
      flexWrap: "wrap",
      justifyContent: "flex-end",
    });
    actions.appendChild(
      this.actionButton("↑", "#777", () => {
        if (index <= 0) return;
        const [item] = this.endpoints.splice(index, 1);
        this.endpoints.splice(index - 1, 0, item);
        this.persist();
        this.rerender();
      }),
    );
    actions.appendChild(
      this.actionButton("↓", "#777", () => {
        if (index >= this.endpoints.length - 1) return;
        const [item] = this.endpoints.splice(index, 1);
        this.endpoints.splice(index + 1, 0, item);
        this.persist();
        this.rerender();
      }),
    );
    const expandButton = this.actionButton(
      isExpanded ? t("endpoint-collapse-details") : t("endpoint-details"),
      "#59c0bc",
      () => {
        if (isExpanded) this.expandedEndpointIds.delete(endpoint.id);
        else this.expandedEndpointIds.add(endpoint.id);
        this.render();
      },
    );
    expandButton.id = `endpoint-expand-${endpoint.id}`;
    actions.appendChild(expandButton);
    actions.appendChild(
      this.actionButton(t("endpoint-delete"), "#f44336", () => {
        if (this.endpoints.length <= 1) {
          endpoint.enabled = false;
        } else {
          this.endpoints = this.endpoints.filter(
            (item) => item.id !== endpoint.id,
          );
          this.expandedEndpointIds.delete(endpoint.id);
        }
        this.persist();
        this.rerender();
      }),
    );
    header.appendChild(actions);
    card.appendChild(header);

    if (isExpanded) {
      card.appendChild(this.renderEndpointDetails(endpoint));
    }
    return card;
  }

  private renderEnableSwitch(endpoint: LLMEndpoint): HTMLElement {
    const document = doc();
    const button = document.createElementNS(
      HTML_NAMESPACE,
      "button",
    ) as HTMLElementTagNameMap["button"];
    button.type = "button";
    button.title = endpoint.enabled
      ? t("endpoint-enabled")
      : t("endpoint-disabled");
    Object.assign(button.style, {
      width: "42px",
      height: "22px",
      border: "none",
      borderRadius: "999px",
      padding: "2px",
      cursor: "pointer",
      background: endpoint.enabled ? "#4caf50" : "#bdbdbd",
      transition: "background 0.2s ease",
      flex: "0 0 auto",
    });
    const knob = document.createElementNS(
      HTML_NAMESPACE,
      "span",
    ) as HTMLElementTagNameMap["span"];
    Object.assign(knob.style, {
      display: "block",
      width: "18px",
      height: "18px",
      borderRadius: "50%",
      background: "#fff",
      transform: endpoint.enabled ? "translateX(20px)" : "translateX(0)",
      transition: "transform 0.2s ease",
      boxShadow: "0 1px 3px rgba(0,0,0,0.25)",
    });
    button.appendChild(knob);
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      endpoint.enabled = !endpoint.enabled;
      this.persist();
      this.rerender();
    });
    return button;
  }

  private renderEndpointDetails(endpoint: LLMEndpoint): HTMLElement {
    const document = doc();
    const details = document.createElementNS(
      HTML_NAMESPACE,
      "div",
    ) as HTMLElementTagNameMap["div"];
    Object.assign(details.style, {
      padding: "14px 12px 16px",
      background: "var(--ai-surface)",
    });

    const apiUrl = this.renderApiUrlField(endpoint);
    details.appendChild(apiUrl.group);
    details.appendChild(this.renderApiKeyField(endpoint, apiUrl.input));
    details.appendChild(this.renderModelField(endpoint));
    details.appendChild(this.renderCustomHeadersField(endpoint));
    details.appendChild(this.renderPdfProcessModeField(endpoint));
    if (endpointSupportsReasoningEffort(endpoint)) {
      details.appendChild(this.renderReasoningEffortField(endpoint));
    }
    details.appendChild(this.renderConnectionTest(endpoint));
    return details;
  }

  private renderApiUrlField(endpoint: LLMEndpoint) {
    const document = doc();
    const group = document.createElementNS(
      HTML_NAMESPACE,
      "div",
    ) as HTMLElementTagNameMap["div"];
    Object.assign(group.style, {
      marginBottom: "24px",
    });

    const label = document.createElementNS(
      HTML_NAMESPACE,
      "label",
    ) as HTMLElementTagNameMap["label"];
    label.textContent = t("endpoint-api-url-label");
    Object.assign(label.style, {
      display: "block",
      marginBottom: "8px",
      fontSize: "14px",
      fontWeight: "600",
      color: "var(--ai-text)",
    });
    group.appendChild(label);

    const apiUrlInput = createInput(
      `endpoint-${endpoint.id}-url`,
      "text",
      endpoint.apiUrl,
      LLMEndpointManager.providerDefaults(endpoint.providerType).apiUrl,
    );
    apiUrlInput.addEventListener("input", () => {
      endpoint.apiUrl = apiUrlInput.value;
      this.updateEndpointPreview(endpoint);
      this.persist();
    });
    if (endpoint.providerType === "openai-compat") {
      let previousDefault = defaultCompatibleModel(endpoint.apiUrl);
      apiUrlInput.addEventListener("change", () => {
        const nextDefault = defaultCompatibleModel(apiUrlInput.value);
        const field = document.getElementById(
          `setting-endpoint-${endpoint.id}-model`,
        ) as HTMLInputElement | null;
        if (field) field.placeholder = nextDefault;
        if (
          previousDefault !== nextDefault &&
          endpoint.model === previousDefault
        ) {
          endpoint.model = nextDefault;
          if (field) field.value = nextDefault;
          this.persist();
        }
        previousDefault = nextDefault;
      });
    }
    group.appendChild(apiUrlInput);

    const description = document.createElementNS(
      HTML_NAMESPACE,
      "div",
    ) as HTMLElementTagNameMap["div"];
    Object.assign(description.style, {
      marginTop: "6px",
      display: "flex",
      alignItems: "center",
      gap: "6px",
      fontSize: "12px",
      color: "var(--ai-text-muted)",
      minWidth: "0",
    });

    const required = document.createElementNS(
      HTML_NAMESPACE,
      "span",
    ) as HTMLElementTagNameMap["span"];
    required.textContent = t("endpoint-required");
    Object.assign(required.style, {
      flex: "0 0 auto",
    });

    const preview = document.createElementNS(
      HTML_NAMESPACE,
      "span",
    ) as HTMLElementTagNameMap["span"];
    preview.setAttribute("data-endpoint-preview", endpoint.id);
    Object.assign(preview.style, {
      display: "block",
      minWidth: "0",
      maxWidth: "100%",
      overflow: "hidden",
      textOverflow: "ellipsis",
      whiteSpace: "nowrap",
    });

    description.appendChild(required);
    description.appendChild(preview);
    group.appendChild(description);
    this.updateEndpointPreview(endpoint, preview);
    return { group, input: apiUrlInput };
  }

  private renderApiKeyField(
    endpoint: LLMEndpoint,
    apiUrlInput: HTMLInputElement,
  ): HTMLElement {
    const document = doc();
    const required = {
      label: t("endpoint-api-key-required-label"),
      placeholder: "sk-...",
      help: t("endpoint-api-key-help"),
    };
    const optional = {
      label: t("endpoint-api-key-label"),
      placeholder: t("endpoint-optional"),
      help:
        endpoint.providerType === "ollama"
          ? t("endpoint-ollama-key-help")
          : t("endpoint-local-key-help"),
    };
    const keyHints = () =>
      LLMEndpointManager.providerAllowsEmptyApiKey(
        endpoint.providerType,
        apiUrlInput.value,
      )
        ? optional
        : required;
    let hints = keyHints();
    const wrapper = document.createElementNS(
      HTML_NAMESPACE,
      "div",
    ) as HTMLElementTagNameMap["div"];
    Object.assign(wrapper.style, {
      display: "flex",
      alignItems: "center",
      gap: "8px",
      width: "100%",
    });

    const apiKeyInput = createInput(
      `endpoint-${endpoint.id}-key`,
      "password",
      endpoint.apiKey,
      hints.placeholder,
    );
    Object.assign(apiKeyInput.style, {
      flex: "1 1 auto",
      minWidth: "0",
    });
    apiKeyInput.addEventListener("input", () => {
      endpoint.apiKey = apiKeyInput.value;
      this.persist();
    });

    const toggleButton = document.createElementNS(
      HTML_NAMESPACE,
      "button",
    ) as HTMLElementTagNameMap["button"];
    toggleButton.type = "button";
    toggleButton.textContent = "👁";
    toggleButton.title = t("endpoint-toggle-key");
    Object.assign(toggleButton.style, {
      flex: "0 0 auto",
      width: "38px",
      minHeight: "38px",
      border: "1px solid var(--ai-border)",
      borderRadius: "4px",
      background: "var(--ai-surface-2)",
      color: "var(--ai-text)",
      cursor: "pointer",
      fontSize: "14px",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
    });
    toggleButton.addEventListener("click", () => {
      const isHidden = apiKeyInput.type === "password";
      apiKeyInput.type = isHidden ? "text" : "password";
      toggleButton.textContent = isHidden ? "🙈" : "👁";
    });

    wrapper.appendChild(apiKeyInput);
    wrapper.appendChild(toggleButton);
    const group = createFormGroup(hints.label, wrapper, hints.help);
    if (endpoint.providerType === "openai-compat") {
      apiUrlInput.addEventListener("input", () => {
        const next = keyHints();
        if (next === hints) return;
        hints = next;
        apiKeyInput.placeholder = hints.placeholder;
        group.querySelector("label")!.textContent = hints.label;
        group.querySelector(".form-description")!.textContent = hints.help;
      });
    }
    return group;
  }

  private renderModelField(endpoint: LLMEndpoint): HTMLElement {
    const document = doc();
    const wrapper = document.createElementNS(
      HTML_NAMESPACE,
      "div",
    ) as HTMLElementTagNameMap["div"];
    Object.assign(wrapper.style, {
      display: "flex",
      flexDirection: "column",
      gap: "8px",
    });

    const row = document.createElementNS(
      HTML_NAMESPACE,
      "div",
    ) as HTMLElementTagNameMap["div"];
    Object.assign(row.style, {
      display: "flex",
      alignItems: "center",
      gap: "8px",
    });

    const modelInput = createInput(
      `endpoint-${endpoint.id}-model`,
      "text",
      endpoint.model,
      endpoint.providerType === "openai-compat"
        ? defaultCompatibleModel(endpoint.apiUrl)
        : LLMEndpointManager.providerDefaults(endpoint.providerType).model,
    );
    modelInput.addEventListener("input", () => {
      endpoint.model = modelInput.value;
      this.updateEndpointPreview(endpoint);
      this.persist();
    });
    row.appendChild(modelInput);

    const fetchButton = createStyledButton(
      t("endpoint-fetch-models"),
      "#667eea",
      "small",
    );
    row.appendChild(fetchButton);
    wrapper.appendChild(row);

    const modelList = document.createElementNS(
      HTML_NAMESPACE,
      "div",
    ) as HTMLElementTagNameMap["div"];
    Object.assign(modelList.style, {
      display: "none",
      border: "1px solid var(--ai-border)",
      borderRadius: "4px",
      maxHeight: "220px",
      overflowY: "auto",
      background: "var(--ai-surface)",
    });
    wrapper.appendChild(modelList);

    fetchButton.addEventListener("click", () => {
      void this.fetchModels(endpoint, modelList, modelInput);
    });

    return createFormGroup(
      t("endpoint-model-label"),
      wrapper,
      fieldDescription(t("endpoint-model-help")),
    );
  }

  private renderCustomHeadersField(endpoint: LLMEndpoint): HTMLElement {
    const document = doc();
    const wrapper = document.createElement("div");
    const input = document.createElement("textarea");
    input.id = `setting-endpoint-${endpoint.id}-customHeaders`;
    input.value = endpoint.customHeaders || "";
    input.placeholder = t("endpoint-custom-headers-placeholder");
    input.rows = 4;
    input.spellcheck = false;
    Object.assign(input.style, {
      width: "100%",
      padding: "10px 12px",
      fontSize: "13px",
      fontFamily: "monospace",
      border: "1px solid var(--ai-border)",
      borderRadius: "4px",
      background: "var(--ai-surface-2)",
      color: "var(--ai-text)",
      boxSizing: "border-box",
      resize: "vertical",
    });
    wrapper.appendChild(input);

    const error = document.createElement("div");
    error.id = `${input.id}-error`;
    error.setAttribute("role", "status");
    input.setAttribute("aria-describedby", error.id);
    Object.assign(error.style, {
      color: "#f44336",
      fontSize: "12px",
      marginTop: "6px",
    });
    wrapper.appendChild(error);

    const validate = () => {
      try {
        parseCustomRequestHeaders(input.value);
        error.textContent = "";
        input.setAttribute("aria-invalid", "false");
      } catch (cause) {
        error.textContent =
          cause instanceof Error ? cause.message : String(cause);
        input.setAttribute("aria-invalid", "true");
      }
    };
    input.addEventListener("input", () => {
      endpoint.customHeaders = input.value;
      validate();
      this.persist();
    });
    validate();

    const group = createFormGroup(
      t("endpoint-custom-headers-label"),
      wrapper,
      t("endpoint-custom-headers-help"),
    );
    group.querySelector("label")?.setAttribute("for", input.id);
    return group;
  }

  private renderPdfProcessModeField(endpoint: LLMEndpoint): HTMLElement {
    const document = doc();
    const value = LLMEndpointManager.normalizePdfProcessMode(
      endpoint.pdfProcessMode,
    );
    endpoint.pdfProcessMode = value;

    const wrapper = document.createElementNS(
      HTML_NAMESPACE,
      "div",
    ) as HTMLElementTagNameMap["div"];
    Object.assign(wrapper.style, {
      display: "flex",
      flexDirection: "column",
      gap: "8px",
    });

    const select = createSelect(
      `endpoint-${endpoint.id}-pdfProcessMode`,
      pdfProcessModeOptions(),
      value,
      (newValue) => {
        endpoint.pdfProcessMode =
          LLMEndpointManager.normalizePdfProcessMode(newValue);
        this.persist();
        this.render();
      },
    );
    wrapper.appendChild(select);

    const effectiveMode =
      LLMEndpointManager.getEffectivePdfProcessMode(endpoint);
    const effectiveLabel = localizedPdfProcessModeLabel(effectiveMode);
    const supportsBase64 = this.endpointSupportsPdfBase64(endpoint);
    const status = document.createElementNS(
      HTML_NAMESPACE,
      "div",
    ) as HTMLElementTagNameMap["div"];
    Object.assign(status.style, {
      display: "flex",
      alignItems: "center",
      gap: "8px",
      flexWrap: "wrap",
      color: "var(--ai-text-muted)",
      fontSize: "12px",
      lineHeight: "1.45",
    });

    const badge = document.createElementNS(
      HTML_NAMESPACE,
      "span",
    ) as HTMLElementTagNameMap["span"];
    badge.textContent = t("endpoint-effective-pdf-mode", {
      mode: effectiveLabel,
    });
    Object.assign(badge.style, {
      display: "inline-flex",
      alignItems: "center",
      padding: "2px 8px",
      borderRadius: "999px",
      border:
        effectiveMode === "base64" && !supportsBase64
          ? "1px solid rgba(245, 124, 0, 0.65)"
          : "1px solid rgba(89, 192, 188, 0.45)",
      background:
        effectiveMode === "base64" && !supportsBase64
          ? "rgba(245, 124, 0, 0.1)"
          : "rgba(89, 192, 188, 0.1)",
      color:
        effectiveMode === "base64" && !supportsBase64 ? "#f57c00" : "#3aa7a3",
      fontWeight: "600",
    });
    status.appendChild(badge);

    const hint = document.createElementNS(
      HTML_NAMESPACE,
      "span",
    ) as HTMLElementTagNameMap["span"];
    if (effectiveMode === "base64" && !supportsBase64) {
      hint.textContent = t("endpoint-pdf-unsupported");
      hint.style.color = "#f57c00";
    } else if (value === "global") {
      hint.textContent = t("endpoint-pdf-global-help");
    } else {
      hint.textContent = t("endpoint-pdf-override-help");
    }
    status.appendChild(hint);
    wrapper.appendChild(status);

    return createFormGroup(
      t("endpoint-pdf-mode-label"),
      wrapper,
      fieldDescription(t("endpoint-pdf-mode-help")),
    );
  }

  private renderReasoningEffortField(endpoint: LLMEndpoint): HTMLElement {
    const defaults = LLMEndpointManager.providerDefaults(endpoint.providerType);
    const value = normalizeReasoningEffortSetting(
      endpoint.reasoningEffort,
      defaults.reasoningEffort || "default",
    );
    endpoint.reasoningEffort = value;

    const select = createSelect(
      `endpoint-${endpoint.id}-reasoningEffort`,
      reasoningEffortOptions(),
      value,
      (newValue) => {
        endpoint.reasoningEffort = normalizeReasoningEffortSetting(
          newValue,
          "default",
        );
        this.persist();
      },
    );

    return createFormGroup(t("endpoint-reasoning-label"), select);
  }

  private renderConnectionTest(endpoint: LLMEndpoint): HTMLElement {
    const document = doc();
    const wrapper = document.createElementNS(
      HTML_NAMESPACE,
      "div",
    ) as HTMLElementTagNameMap["div"];
    Object.assign(wrapper.style, {
      display: "flex",
      flexDirection: "column",
      gap: "8px",
    });
    const actions = document.createElementNS(
      HTML_NAMESPACE,
      "div",
    ) as HTMLElementTagNameMap["div"];
    Object.assign(actions.style, {
      display: "flex",
      alignItems: "center",
      gap: "8px",
      flexWrap: "wrap",
    });
    const testButton = createStyledButton(
      t("endpoint-test-connection"),
      "#2196f3",
      "small",
    );
    testButton.id = `endpoint-test-button-${endpoint.id}`;
    testButton.classList.add("ai-butler-endpoint-test-button");
    const copyButton = createStyledButton(
      t("endpoint-copy-details"),
      "#777",
      "small",
    );
    const status = document.createElementNS(
      HTML_NAMESPACE,
      "pre",
    ) as HTMLElementTagNameMap["pre"];
    status.id = `endpoint-status-${endpoint.id}`;
    Object.assign(status.style, {
      margin: "0",
      minHeight: "48px",
      maxHeight: "180px",
      overflowY: "auto",
      padding: "8px 10px",
      border: "1px solid var(--ai-border)",
      borderRadius: "4px",
      background: "var(--ai-surface-2)",
      color: "var(--ai-text-muted)",
      fontSize: "12px",
      lineHeight: "1.5",
      whiteSpace: "pre-wrap",
      wordBreak: "break-word",
      fontFamily:
        'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
    });
    testButton.addEventListener("click", () => {
      void this.testEndpoint(endpoint, status);
    });
    copyButton.addEventListener("click", () => {
      void this.copyConnectionDetails(status);
    });
    actions.appendChild(testButton);
    actions.appendChild(copyButton);
    wrapper.appendChild(actions);
    wrapper.appendChild(status);
    return createFormGroup(
      t("endpoint-connection-test"),
      wrapper,
      fieldDescription(t("endpoint-test-help")),
    );
  }

  private async fetchModels(
    endpoint: LLMEndpoint,
    container: HTMLElement,
    modelInput: HTMLInputElement,
  ): Promise<void> {
    container.style.display = "block";
    container.textContent = t("endpoint-fetching-models");
    try {
      this.persist();
      const models = await LLMService.listModels(endpoint.providerType, {
        apiUrl: endpoint.apiUrl,
        apiKey: endpoint.apiKey,
        model: endpoint.model,
        customHeaders: parseCustomRequestHeaders(endpoint.customHeaders),
        stream: false,
      });
      this.renderModelList(models, container, endpoint, modelInput);
    } catch (error: any) {
      container.textContent = error?.message || String(error);
      container.style.color = "#f44336";
    }
  }

  private renderModelList(
    models: LLMModelInfo[],
    container: HTMLElement,
    endpoint: LLMEndpoint,
    modelInput: HTMLInputElement,
  ): void {
    const document = doc();
    container.innerHTML = "";
    container.style.color = "var(--ai-text)";
    if (models.length === 0) {
      container.textContent = t("endpoint-no-models");
      return;
    }

    models.forEach((model) => {
      const item = document.createElementNS(
        HTML_NAMESPACE,
        "button",
      ) as HTMLElementTagNameMap["button"];
      item.type = "button";
      item.textContent = model.name ? `${model.id} - ${model.name}` : model.id;
      Object.assign(item.style, {
        display: "block",
        width: "100%",
        textAlign: "left",
        padding: "8px 10px",
        border: "none",
        background: "transparent",
        color: "var(--ai-text)",
        cursor: "pointer",
        fontSize: "12px",
      });
      item.addEventListener("mouseenter", () => {
        item.style.background = "var(--ai-hover)";
      });
      item.addEventListener("mouseleave", () => {
        item.style.background = "transparent";
      });
      item.addEventListener("click", () => {
        endpoint.model = model.id;
        modelInput.value = model.id;
        this.updateEndpointPreview(endpoint);
        this.persist();
        container.style.display = "none";
      });
      container.appendChild(item);
    });
  }

  private openAddEndpointDialog(): void {
    const mountTarget =
      this.options.modalHost || this.root.parentElement || this.root;
    const document = mountTarget.ownerDocument || doc();
    const overlay = document.createElementNS(
      HTML_NAMESPACE,
      "div",
    ) as HTMLElementTagNameMap["div"];
    Object.assign(overlay.style, {
      position: "fixed",
      background: "rgba(0,0,0,0.35)",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      padding: "16px 24px",
      boxSizing: "border-box",
      zIndex: "9999",
    });

    const dialog = document.createElementNS(
      HTML_NAMESPACE,
      "div",
    ) as HTMLElementTagNameMap["div"];
    Object.assign(dialog.style, {
      width: "400px",
      maxWidth: "calc(100% - 32px)",
      maxHeight: "calc(100% - 32px)",
      overflow: "visible",
      background: "var(--ai-surface)",
      color: "var(--ai-text)",
      border: "1px solid var(--ai-border)",
      borderRadius: "8px",
      boxShadow: "0 12px 32px rgba(0,0,0,0.25)",
      padding: "18px",
      boxSizing: "border-box",
    });

    const title = document.createElementNS(
      HTML_NAMESPACE,
      "h3",
    ) as HTMLElementTagNameMap["h3"];
    title.textContent = t("endpoint-add-provider-title");
    Object.assign(title.style, {
      margin: "0 0 14px 0",
      fontSize: "16px",
      color: "var(--ai-text)",
      paddingBottom: "14px",
      borderBottom: "1px solid var(--ai-border)",
    });
    dialog.appendChild(title);

    const draft: DraftEndpoint = {
      name: "",
      providerType: "openai-compat",
    };

    const nameInput = createInput(
      "new-endpoint-name",
      "text",
      "",
      t("endpoint-provider-name-placeholder"),
    );
    const nameGroup = createFormGroup(t("endpoint-provider-name"), nameInput);
    dialog.appendChild(nameGroup);

    const providerSelect = createSelect(
      "new-endpoint-provider",
      endpointProviderOptions(),
      draft.providerType,
      (value) => {
        draft.providerType = value as LLMEndpointProviderType;
      },
    );
    const providerDropdown = providerSelect.querySelector(
      ".custom-select-dropdown",
    ) as HTMLElement | null;
    if (providerDropdown) {
      Object.assign(providerDropdown.style, {
        top: "calc(100% - 1px)",
        marginTop: "0",
        maxHeight: "none",
        overflowY: "visible",
        borderRadius: "0 0 6px 6px",
        boxShadow: "0 14px 28px rgba(0,0,0,0.2)",
        zIndex: "10000",
      });
    }
    const providerGroup = createFormGroup(
      t("endpoint-provider-type"),
      providerSelect,
    );
    Object.assign(providerGroup.style, {
      position: "relative",
      zIndex: "2",
    });
    dialog.appendChild(providerGroup);

    const error = document.createElementNS(
      HTML_NAMESPACE,
      "div",
    ) as HTMLElementTagNameMap["div"];
    Object.assign(error.style, {
      color: "#f44336",
      fontSize: "12px",
      minHeight: "18px",
      marginTop: "-8px",
      marginBottom: "8px",
    });
    dialog.appendChild(error);

    const actions = document.createElementNS(
      HTML_NAMESPACE,
      "div",
    ) as HTMLElementTagNameMap["div"];
    Object.assign(actions.style, {
      display: "flex",
      justifyContent: "flex-end",
      gap: "8px",
      marginTop: "16px",
    });
    const cancelButton = createStyledButton(
      t("endpoint-cancel"),
      "#777",
      "small",
    );
    const confirmButton = createStyledButton(
      t("endpoint-ok"),
      "#4caf50",
      "small",
    );
    confirmButton.disabled = true;
    confirmButton.style.opacity = "0.45";
    actions.appendChild(cancelButton);
    actions.appendChild(confirmButton);
    dialog.appendChild(actions);
    overlay.appendChild(dialog);

    const syncOverlayBounds = () => {
      const rect = mountTarget.getBoundingClientRect();
      Object.assign(overlay.style, {
        top: `${Math.max(0, rect.top)}px`,
        left: `${Math.max(0, rect.left)}px`,
        width: `${Math.max(0, rect.width)}px`,
        height: `${Math.max(0, rect.height)}px`,
      });
    };
    const win = document.defaultView;
    const cleanup = () => {
      win?.removeEventListener("resize", syncOverlayBounds);
      overlay.remove();
    };
    const validate = () => {
      draft.name = nameInput.value.trim();
      let message = "";
      if (!draft.name) message = t("endpoint-name-required");
      else if (!this.isNameUnique(draft.name))
        message = t("endpoint-name-unique");
      error.textContent = message;
      confirmButton.disabled = Boolean(message);
      confirmButton.style.opacity = message ? "0.45" : "1";
    };

    nameInput.addEventListener("input", validate);
    cancelButton.addEventListener("click", cleanup);
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) cleanup();
    });
    confirmButton.addEventListener("click", () => {
      validate();
      if (confirmButton.disabled) return;
      const endpoint = LLMEndpointManager.createEndpoint(draft.providerType);
      endpoint.name = draft.name;
      this.endpoints.push(endpoint);
      this.expandedEndpointIds.add(endpoint.id);
      this.persist();
      cleanup();
      this.rerender();
    });

    if (!mountTarget) return;
    syncOverlayBounds();
    win?.addEventListener("resize", syncOverlayBounds);
    mountTarget.appendChild(overlay);
    setTimeout(() => nameInput.focus(), 0);
  }

  private actionButton(
    label: string,
    color: string,
    onClick: () => void,
  ): HTMLButtonElement {
    const button = createStyledButton(label, color, "small");
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      onClick();
    });
    return button;
  }

  private endpointSupportsPdfBase64(endpoint: LLMEndpoint): boolean {
    try {
      return LLMService.endpointSupportsPdfBase64(endpoint);
    } catch {
      return true;
    }
  }

  private describeEndpointPdfMode(endpoint: LLMEndpoint): string {
    const configured = LLMEndpointManager.normalizePdfProcessMode(
      endpoint.pdfProcessMode,
    );
    const effective = LLMEndpointManager.getEffectivePdfProcessMode(endpoint);
    const effectiveLabel = localizedPdfProcessModeLabel(effective);
    return configured === "global"
      ? t("endpoint-follow-global", { mode: effectiveLabel })
      : effectiveLabel;
  }

  private async testEndpoint(
    endpoint: LLMEndpoint,
    status: HTMLElement,
  ): Promise<void> {
    status.textContent = t("endpoint-testing");
    status.style.color = "var(--ai-text-muted)";

    try {
      this.persist();
      const result = await LLMService.testEndpointConnection(endpoint);
      status.textContent = result || t("endpoint-connection-success");
      status.style.color = "#4caf50";
    } catch (error: any) {
      status.textContent = error?.message || String(error);
      status.style.color = "#f44336";
    }
  }

  private updateEndpointPreview(
    endpoint: LLMEndpoint,
    target?: HTMLElement | null,
  ): void {
    const preview =
      target ||
      (this.root.querySelector(
        `[data-endpoint-preview="${endpoint.id}"]`,
      ) as HTMLElement | null);
    if (!preview) return;
    const endpointUrl = this.buildEndpointPreview(endpoint);
    preview.textContent = t("endpoint-preview", { url: endpointUrl });
    preview.title = endpointUrl;
  }

  private buildEndpointPreview(endpoint: LLMEndpoint): string {
    const defaults = LLMEndpointManager.providerDefaults(endpoint.providerType);
    const rawUrl = (endpoint.apiUrl || defaults.apiUrl).trim();
    const model = (endpoint.model || defaults.model)
      .trim()
      .replace(/^models\//, "");

    if (endpoint.providerType === "openai") {
      return this.toResponsesEndpoint(rawUrl, "/v1");
    }
    if (
      endpoint.providerType === "openai-compat" ||
      endpoint.providerType === "openrouter"
    ) {
      return this.toChatCompletionsEndpoint(rawUrl);
    }
    if (endpoint.providerType === "google") {
      const base = rawUrl
        .replace(/\/+$/, "")
        .replace(/\/v1beta(?:\/.*)?$/i, "");
      return `${base}/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
    }
    if (endpoint.providerType === "anthropic") {
      const base = rawUrl.replace(/\/+$/, "").replace(/\/v1(?:\/.*)?$/i, "");
      return `${base}/v1/messages`;
    }
    if (endpoint.providerType === "ollama") {
      return this.toOllamaChatEndpoint(rawUrl);
    }
    return this.toResponsesEndpoint(rawUrl, "");
  }

  private toResponsesEndpoint(url: string, defaultVersionPath: string): string {
    const raw = url.trim().replace(/\/+$/, "");
    if (!raw) return "";
    if (/\/responses$/i.test(raw)) return raw;
    if (/\/v\d+(?:beta)?$/i.test(raw)) return `${raw}/responses`;
    if (/\/v\d+(?:beta)?\/.+$/i.test(raw)) {
      return raw.replace(/(\/v\d+(?:beta)?)(?:\/.*)?$/i, "$1/responses");
    }
    return `${raw}${defaultVersionPath}/responses`;
  }

  private toChatCompletionsEndpoint(url: string): string {
    const raw = url.trim().replace(/\/+$/, "");
    if (!raw) return "";
    if (/\/(?:v\d+(?:beta)?\/)?chat\/completions$/i.test(raw)) return raw;
    if (/\/v\d+(?:beta)?$/i.test(raw)) return `${raw}/chat/completions`;
    if (/\/v\d+(?:beta)?\/.+$/i.test(raw)) {
      return raw.replace(/(\/v\d+(?:beta)?)(?:\/.*)?$/i, "$1/chat/completions");
    }
    return `${raw}/v1/chat/completions`;
  }

  private toOllamaChatEndpoint(url: string): string {
    const raw = url.trim().replace(/\/+$/, "");
    if (!raw) return "";
    const base = raw
      .replace(/\/v1(?:\/chat\/completions)?$/i, "")
      .replace(/\/api(?:\/chat|\/generate|\/tags)?$/i, "")
      .replace(/\/chat$/i, "")
      .replace(/\/generate$/i, "");
    return `${base}/api/chat`;
  }

  private async copyConnectionDetails(status: HTMLElement): Promise<void> {
    const text = (status.textContent || "").trim();
    if (!text) {
      new ztoolkit.ProgressWindow(t("endpoint-connection-test"), {
        closeTime: 1800,
      })
        .createLine({ text: t("endpoint-no-test-details"), type: "default" })
        .show();
      return;
    }

    const document = status.ownerDocument || doc();
    const win = document.defaultView as (Window & typeof globalThis) | null;
    const clipboard = win?.navigator?.clipboard;

    try {
      if (clipboard?.writeText) {
        await clipboard.writeText(text);
      } else {
        throw new Error("clipboard api unavailable");
      }
    } catch {
      try {
        const host = document.body || document.documentElement;
        if (!host) throw new Error("document host unavailable");
        const textarea = document.createElementNS(
          HTML_NAMESPACE,
          "textarea",
        ) as HTMLElementTagNameMap["textarea"];
        textarea.value = text;
        Object.assign(textarea.style, {
          position: "fixed",
          left: "-9999px",
          top: "0",
        });
        host.appendChild(textarea);
        textarea.select();
        document.execCommand("copy");
        textarea.remove();
      } catch {
        new ztoolkit.ProgressWindow(t("endpoint-connection-test"), {
          closeTime: 2200,
        })
          .createLine({ text: t("endpoint-copy-failed"), type: "fail" })
          .show();
        return;
      }
    }

    new ztoolkit.ProgressWindow(t("endpoint-connection-test"), {
      closeTime: 1500,
    })
      .createLine({ text: t("endpoint-copy-success"), type: "success" })
      .show();
  }
}

export default EndpointSettingsPanel;
