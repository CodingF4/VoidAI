import { useMutation, useQuery } from "@tanstack/react-query";
import type { Conversation, Message } from "@shared/schema";
import { apiRequest, queryClient } from "@/lib/queryClient";

/**
 * Past chats ("conversations") for the signed-in user (guests too).
 * Backend routes: GET/POST /api/conversations, PATCH/DELETE /api/conversations/:id,
 * GET /api/conversations/:id/messages.
 */
export const CONVERSATIONS_KEY = ["/api/conversations"] as const;
export const conversationMessagesKey = (id: number | null) =>
  ["/api/conversations", id, "messages"] as const;

export function useConversations() {
  return useQuery<Conversation[]>({ queryKey: CONVERSATIONS_KEY });
}

export function useConversationMessages(id: number | null) {
  return useQuery<Message[]>({
    queryKey: conversationMessagesKey(id),
    queryFn: async () => {
      const res = await apiRequest("GET", `/api/conversations/${id}/messages`);
      return res.json();
    },
    enabled: id !== null,
  });
}

export function useCreateConversation() {
  return useMutation({
    mutationFn: async (title?: string): Promise<Conversation> => {
      const res = await apiRequest("POST", "/api/conversations", title ? { title } : {});
      return res.json();
    },
    onSuccess: (created) => {
      queryClient.setQueryData<Conversation[]>(CONVERSATIONS_KEY, (old = []) => [
        created,
        ...old.filter((c) => c.id !== created.id),
      ]);
      queryClient.setQueryData(conversationMessagesKey(created.id), []);
    },
  });
}

export function useRenameConversation() {
  return useMutation({
    mutationFn: async ({ id, title }: { id: number; title: string }): Promise<Conversation> => {
      const res = await apiRequest("PATCH", `/api/conversations/${id}`, { title });
      return res.json();
    },
    onSuccess: (updated) => {
      queryClient.setQueryData<Conversation[]>(CONVERSATIONS_KEY, (old = []) =>
        old.map((c) => (c.id === updated.id ? updated : c)),
      );
    },
  });
}

export function useDeleteConversation() {
  return useMutation({
    mutationFn: async (id: number) => {
      await apiRequest("DELETE", `/api/conversations/${id}`);
      return id;
    },
    onSuccess: (id) => {
      queryClient.setQueryData<Conversation[]>(CONVERSATIONS_KEY, (old = []) =>
        old.filter((c) => c.id !== id),
      );
      queryClient.removeQueries({ queryKey: conversationMessagesKey(id) });
    },
  });
}

/** Put a conversation the server just touched at the top of the list (newest activity first). */
export function upsertConversation(conversation: Conversation) {
  queryClient.setQueryData<Conversation[]>(CONVERSATIONS_KEY, (old = []) => [
    conversation,
    ...old.filter((c) => c.id !== conversation.id),
  ]);
}

export type ConversationGroup = { label: string; items: Conversation[] };

/** Group chats by Today / Yesterday / Last 7 days / Older, using updatedAt. */
export function groupConversations(list: Conversation[], now = new Date()): ConversationGroup[] {
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const day = 24 * 60 * 60 * 1000;
  const groups: ConversationGroup[] = [
    { label: "Today", items: [] },
    { label: "Yesterday", items: [] },
    { label: "Last 7 days", items: [] },
    { label: "Older", items: [] },
  ];
  const sorted = [...list].sort(
    (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
  );
  for (const c of sorted) {
    const t = new Date(c.updatedAt).getTime();
    if (t >= startOfToday) groups[0].items.push(c);
    else if (t >= startOfToday - day) groups[1].items.push(c);
    else if (t >= startOfToday - 7 * day) groups[2].items.push(c);
    else groups[3].items.push(c);
  }
  return groups.filter((g) => g.items.length > 0);
}
