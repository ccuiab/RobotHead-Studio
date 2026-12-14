import { Octagon } from "lucide-react";

export default function EmergencyStop({ onStop }: { onStop?: () => void }) {
  return <button type="button" className="danger emergency-stop" disabled={!onStop}
    title={onStop ? "Emergency stop" : "Connect Nano to enable STOP"} aria-label="Emergency stop" onClick={onStop}>
    <Octagon size={15} />STOP
  </button>;
}
