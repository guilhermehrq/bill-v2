export const MAX_HISTORY = 30;

/** Últimas mensagens que cabem no limite da rota, começando por uma do usuário. */
export function trimHistory<T extends { role: string }>(messages: T[]): T[] {
  const tail = messages.slice(-MAX_HISTORY);
  const firstUser = tail.findIndex((m) => m.role === "user");
  return firstUser <= 0 ? tail : tail.slice(firstUser);
}
