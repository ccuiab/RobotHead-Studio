import { Octagon } from "lucide-react";

export default function EmergencyStop({ onStop }: { onStop: () => void }) {
  return <button type="button" className="danger emergency-stop" onClick={onStop}>
    <Octagon size={15} />急停 (STOP)
  </button>;
}
