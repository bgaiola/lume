/** Six digits. As soon as they are all there, they go in without another press. */
export function Digits({
  id,
  value,
  onChange,
  onComplete,
  problem,
}: {
  id: string;
  value: string;
  onChange: (digits: string) => void;
  onComplete: (digits: string) => void;
  /** The id of the text that says what is wrong with them, while there is one. */
  problem?: string;
}): JSX.Element {
  return (
    <input
      id={id}
      className="field login-code"
      name="one-time-code"
      autoFocus
      autoComplete="one-time-code"
      inputMode="numeric"
      maxLength={12}
      aria-invalid={problem !== undefined}
      aria-describedby={problem}
      value={value}
      onChange={(event) => {
        const digits = event.target.value.replace(/\D/g, '').slice(0, 6);
        onChange(digits);
        if (digits.length === 6 && digits !== value) {
          onComplete(digits);
        }
      }}
    />
  );
}
