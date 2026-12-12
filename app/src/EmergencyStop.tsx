import { Octagon } from "lucide-react";

export default function EmergencyStop({ onStop }: { onStop: () => void }) {
  return <button type="button" className="danger emergency-stop" title="Emergency stop" aria-label="Emergency stop" onClick={onStop}>
    <Octagon size={15} />STOP
  </button>;
}
