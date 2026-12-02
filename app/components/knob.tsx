import { useId, useState } from "react";
import styles from "./knob.module.css";

export function Knob({ ariaLabel, selected, onClick, id }: { ariaLabel: string; selected: boolean; onClick: () => void; id?: string }) {
  return (
    <button id={id} className={`${styles.track} ${selected ? styles.track_on : ""}`} aria-label={ariaLabel} role="switch" type="button" aria-checked={selected} onClick={onClick}>
      <div className={`${styles.knob} ${selected ? styles.knob_on : ""}`} />
    </button>
  );
}

/** A labelled knob that submits with its form as `name=on` or `name=off`. */
export function KnobField({ name, label, details, defaultSelected }: { name: string; label: string; details?: string; defaultSelected: boolean }) {
  const [selected, setSelected] = useState(defaultSelected);
  const id = useId();
  return (
    <div className={styles.row}>
      <input type="hidden" name={name} value={selected ? "on" : "off"} />
      <Knob id={id} ariaLabel={label} selected={selected} onClick={() => setSelected(!selected)} />
      <s-stack gap="none">
        <label htmlFor={id} style={{ cursor: "pointer" }}><s-text>{label}</s-text></label>
        {details && <s-text color="subdued">{details}</s-text>}
      </s-stack>
    </div>
  );
}
