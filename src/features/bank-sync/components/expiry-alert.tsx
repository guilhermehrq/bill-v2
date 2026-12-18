import Link from "next/link";
import { TriangleAlert } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";

export const EXPIRY_WARNING_DAYS = 30;

export function ExpiryAlert({
  daysToExpire,
  expired,
}: {
  daysToExpire: number | null;
  expired: boolean;
}) {
  if (!expired && (daysToExpire === null || daysToExpire > EXPIRY_WARNING_DAYS)) return null;
  const text = expired
    ? "A conexão com o banco expirou. Renove o consentimento no Meu Pluggy e cole o novo itemId."
    : `A conexão com o banco expira em ${daysToExpire} ${daysToExpire === 1 ? "dia" : "dias"}. Renove antes para não parar de receber lançamentos.`;
  return (
    <Alert variant={expired ? "destructive" : "default"} className="mb-4">
      <TriangleAlert />
      <AlertTitle>
        {expired ? "Conexão bancária expirada" : "Conexão bancária perto de expirar"}
      </AlertTitle>
      <AlertDescription>
        {text}{" "}
        <Link href="/configuracoes/conexoes" className="underline underline-offset-2">
          Abrir conexões
        </Link>
      </AlertDescription>
    </Alert>
  );
}
