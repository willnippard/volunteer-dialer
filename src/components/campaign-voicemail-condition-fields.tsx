"use client";

import type { VoicemailMatchField } from "@/lib/campaigns/voicemail-rules";

// The field whitelist is a global constraint of this design -- it lives once
// in voicemail-rules.ts, so the UI can never drift from what the service
// actually accepts. This is an alias, not a second declaration.
export type MatchField = VoicemailMatchField;

export const FIELD_LABELS: Record<MatchField, string> = {
  member_status: "Membership status",
  preferred_language: "Preferred language",
  tags: "Tags",
};

export function CampaignVoicemailConditionFields({
  idPrefix,
  field,
  operator,
  selected,
  fieldValues,
  allowDefault,
  onFieldChange,
  onOperatorChange,
  onSelectedChange,
}: {
  idPrefix: string;
  field: MatchField | "";
  operator: "in" | "not_in";
  selected: string[];
  fieldValues: Record<MatchField, string[]>;
  allowDefault: boolean;
  onFieldChange: (field: MatchField | "") => void;
  onOperatorChange: (operator: "in" | "not_in") => void;
  onSelectedChange: (values: string[]) => void;
}) {
  return (
    <>
      <div className="field-group">
        <label htmlFor={`${idPrefix}-field`}>Field</label>
        <select
          id={`${idPrefix}-field`}
          value={field}
          onChange={(event) => {
            onFieldChange(event.target.value as MatchField | "");
            onSelectedChange([]);
          }}
        >
          {/* While a campaign has no default, the ONLY legal thing to add is the
              default -- the service refuses a rule without one. Offering the other
              fields here would invite an error the service is going to reject. */}
          {allowDefault ? (
            <option value="">Everyone else (default)</option>
          ) : (
            <>
              <option value="member_status">Membership status</option>
              <option value="preferred_language">Preferred language</option>
              <option value="tags">Tags</option>
            </>
          )}
        </select>
      </div>

      {field ? (
        <>
          <div className="field-group">
            <label htmlFor={`${idPrefix}-operator`}>Comparison</label>
            <select
              id={`${idPrefix}-operator`}
              value={operator}
              onChange={(event) => onOperatorChange(event.target.value as "in" | "not_in")}
            >
              <option value="in">is one of</option>
              <option value="not_in">is not one of</option>
            </select>
          </div>

          <fieldset className="field-group">
            <legend>Values</legend>
            {/* Only values actually present in this campaign's contacts are
                offered. A rule on a value that isn't in the data could never
                fire, so there is nothing to gain from letting one be typed. */}
            {fieldValues[field].map((value) => (
              <label key={value} htmlFor={`${idPrefix}-value-${value}`}>
                <input
                  id={`${idPrefix}-value-${value}`}
                  type="checkbox"
                  checked={selected.includes(value)}
                  onChange={(event) =>
                    onSelectedChange(
                      event.target.checked
                        ? [...selected, value]
                        : selected.filter((entry) => entry !== value),
                    )
                  }
                />
                {value}
              </label>
            ))}
          </fieldset>
        </>
      ) : null}
    </>
  );
}
