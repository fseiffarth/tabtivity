import { Toggle } from "./Toggle";

/** One switch as a `toggle-card`: what it is, an example of who wants it.
 *  Shared by `RemoteFeaturesPrompt` and the intro's Your tools page. */
export function FeatureCard({ title, desc, checked, onChange }: {
  title: string;
  desc: string;
  checked: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <label className={`toggle-card${checked ? " is-on" : ""}`}>
      <span className="toggle-card-body">
        <span className="toggle-card-title">{title}</span>
        <span className="toggle-card-desc">{desc}</span>
      </span>
      <Toggle checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}
