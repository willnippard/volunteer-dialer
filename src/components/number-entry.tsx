interface NumberEntryProps {
  value: string;
  disabled: boolean;
  valid: boolean;
  onChange: (value: string) => void;
}

export function NumberEntry({ value, disabled, valid, onChange }: NumberEntryProps) {
  return (
    <div className="number-entry">
      <label htmlFor="destination">Canadian phone number</label>
      <input
        id="destination"
        name="destination"
        type="tel"
        inputMode="tel"
        autoComplete="off"
        placeholder="(416) 555-0198"
        value={value}
        disabled={disabled}
        aria-invalid={value.length > 0 && !valid}
        aria-describedby="destination-help"
        onChange={(event) => onChange(event.target.value)}
      />
      <p id="destination-help">
        Paste from Qomon or type a Canadian number. Qomon remains the place for notes and outcomes.
      </p>
    </div>
  );
}
