import { describe, expect, it } from "vitest";
import {
  DEFAULT_FORM_CONFIG,
  deriveOutcomeValue,
  getOutcomeTag,
  isValidFormConfig,
  validateCustomAnswers,
  type CampaignFormConfig,
} from "@/lib/campaigns/form-config";

describe("DEFAULT_FORM_CONFIG", () => {
  it("is valid", () => {
    expect(isValidFormConfig(DEFAULT_FORM_CONFIG)).toBe(true);
  });
});

describe("deriveOutcomeValue", () => {
  it("slugifies the label", () => {
    expect(deriveOutcomeValue("Left flyer", [])).toBe("left-flyer");
  });

  it("appends a numeric suffix to avoid a collision", () => {
    const existing = [{ value: "left-flyer", label: "Left flyer", qomonTag: "left flyer" }];
    expect(deriveOutcomeValue("Left flyer", existing)).toBe("left-flyer-2");
  });
});

describe("isValidFormConfig", () => {
  it("rejects a config with no outcome options", () => {
    expect(isValidFormConfig({ ...DEFAULT_FORM_CONFIG, outcomeOptions: [] })).toBe(false);
  });

  it("rejects duplicate outcome values", () => {
    const duplicated = [DEFAULT_FORM_CONFIG.outcomeOptions[0], DEFAULT_FORM_CONFIG.outcomeOptions[0]];
    expect(isValidFormConfig({ ...DEFAULT_FORM_CONFIG, outcomeOptions: duplicated })).toBe(false);
  });

  it("rejects an outcome option missing a label or Qomon tag", () => {
    const broken = [{ value: "reached", label: "", qomonTag: "contacted" }];
    expect(isValidFormConfig({ ...DEFAULT_FORM_CONFIG, outcomeOptions: broken })).toBe(false);
  });

  it("rejects a select-type custom field with fewer than two options", () => {
    const config = {
      ...DEFAULT_FORM_CONFIG,
      customFields: [{ id: "f1", type: "single_select", label: "Issue", options: ["Housing"] }],
    };
    expect(isValidFormConfig(config)).toBe(false);
  });

  it("rejects a text field that carries an options array", () => {
    const config = {
      ...DEFAULT_FORM_CONFIG,
      customFields: [{ id: "f1", type: "text", label: "Notes", options: ["a", "b"] }],
    };
    expect(isValidFormConfig(config)).toBe(false);
  });

  it("rejects duplicate custom field ids", () => {
    const config = {
      ...DEFAULT_FORM_CONFIG,
      customFields: [
        { id: "f1", type: "checkbox", label: "A" },
        { id: "f1", type: "checkbox", label: "B" },
      ],
    };
    expect(isValidFormConfig(config)).toBe(false);
  });

  it("accepts a well-formed custom field list", () => {
    const config: CampaignFormConfig = {
      ...DEFAULT_FORM_CONFIG,
      customFields: [
        { id: "f1", type: "checkbox", label: "Signed petition?" },
        { id: "f2", type: "single_select", label: "Issue", options: ["Housing", "Transit"] },
      ],
    };
    expect(isValidFormConfig(config)).toBe(true);
  });
});

describe("getOutcomeTag", () => {
  it("returns the matching option's qomonTag", () => {
    expect(getOutcomeTag("reached", DEFAULT_FORM_CONFIG)).toBe("contacted");
  });

  it("throws when no outcome option matches", () => {
    expect(() => getOutcomeTag("not-a-real-outcome", DEFAULT_FORM_CONFIG)).toThrow(
      'No outcome option configured for value "not-a-real-outcome".',
    );
  });
});

describe("validateCustomAnswers", () => {
  const config: CampaignFormConfig = {
    ...DEFAULT_FORM_CONFIG,
    customFields: [
      { id: "petition", type: "checkbox", label: "Signed petition?" },
      { id: "issue", type: "single_select", label: "Top issue", options: ["Housing", "Transit"] },
      { id: "issues", type: "multi_select", label: "All issues", options: ["Housing", "Transit"] },
      { id: "note", type: "text", label: "Anything else?" },
    ],
  };

  it("rejects an answer for an unknown field id", () => {
    const result = validateCustomAnswers([{ fieldId: "nope", value: true }], config);
    expect(result).toEqual({ ok: false, reason: 'Unknown custom field "nope".' });
  });

  it("rejects a non-boolean checkbox value", () => {
    const result = validateCustomAnswers([{ fieldId: "petition", value: "yes" }], config);
    expect(result.ok).toBe(false);
  });

  it("rejects a single-select value outside the field's options", () => {
    const result = validateCustomAnswers([{ fieldId: "issue", value: "Weather" }], config);
    expect(result.ok).toBe(false);
  });

  it("rejects a multi-select value containing an option outside the field's list", () => {
    const result = validateCustomAnswers([{ fieldId: "issues", value: ["Housing", "Weather"] }], config);
    expect(result.ok).toBe(false);
  });

  it("drops an unanswered single-select and multi-select field instead of storing an empty value", () => {
    const result = validateCustomAnswers(
      [
        { fieldId: "issue", value: "" },
        { fieldId: "issues", value: [] },
      ],
      config,
    );
    expect(result).toEqual({ ok: true, answers: [] });
  });

  it("drops a blank text answer but keeps a trimmed one", () => {
    const result = validateCustomAnswers([{ fieldId: "note", value: "   " }], config);
    expect(result).toEqual({ ok: true, answers: [] });
  });

  it("builds a label/type snapshot for each valid answer", () => {
    const result = validateCustomAnswers(
      [
        { fieldId: "petition", value: true },
        { fieldId: "issue", value: "Housing" },
        { fieldId: "issues", value: ["Housing", "Transit"] },
        { fieldId: "note", value: "  Call back later  " },
      ],
      config,
    );
    expect(result).toEqual({
      ok: true,
      answers: [
        { fieldId: "petition", label: "Signed petition?", type: "checkbox", value: true },
        { fieldId: "issue", label: "Top issue", type: "single_select", value: "Housing" },
        { fieldId: "issues", label: "All issues", type: "multi_select", value: ["Housing", "Transit"] },
        { fieldId: "note", label: "Anything else?", type: "text", value: "Call back later" },
      ],
    });
  });
});
