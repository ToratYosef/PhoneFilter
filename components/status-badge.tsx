import { Badge } from "@/components/ui/badge";
import { policyBadgeClass, policyLabel } from "@/lib/policy";

export function StatusBadge({
  status,
}: {
  status: Parameters<typeof policyLabel>[0];
}) {
  return <Badge className={policyBadgeClass(status)}>{policyLabel(status)}</Badge>;
}
