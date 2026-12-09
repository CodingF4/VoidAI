import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation } from "wouter";
import type { Conversation } from "@shared/schema";
import { Menu, MoreHorizontal, PanelLeft, SquarePen, Share2, FileText, Trash2 } from "lucide-react";
import { MessageList, type PendingMessage } from "@/components/chat/message-list";
import { MessageInput } from "@/components/chat/message-input";
import { ChatSidebar } from "@/components/chat/chat-sidebar";
import { ConversationSummary } from "@/components/chat/conversation-summary";
import { ConversationStarters } from "@/components/chat/conversation-starters";
import { VoidOrbMini, VoidWordmark } from "@/components/brand/void-orb";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { apiRequest, queryClient, throwIfResNotOk } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/use-auth";
import { useMediaQuery } from "@/hooks/use-media-query";
import { usePersonalization } from "@/hooks/use-personalization";
import {
  conversationMessagesKey,
  upsertConversation,
  useConversationMessages,
  useConversations,
  useCreateConversation,
  useDeleteConversation,
  useRenameConversation,
} from "@/hooks/use-conversations";
import { cn } from "@/lib/utils";

const SIDEBAR_KEY = "voidchat-sidebar";

export default function Chat() {
  const { toast } = useToast();
  const { user, logoutMutation } = useAuth();
  const [, setLocation] = useLocation();
  const { preferences } = usePersonalization();
  const isDesktop = useMediaQuery("(min-width: 768px)");

  const [inputValue, setInputValue] = useState("");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(() => localStorage.getItem(SIDEBAR_KEY) !== "closed");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);

  // ----- Chats (conversations) -----
  const [activeId, setActiveIdState] = useState<number | null>(null);
  const activeIdRef = useRef<number | null>(null);
  const setActiveId = (id: number | null) => {
    activeIdRef.current = id;
    setActiveIdState(id);
  };

  const conversationsQuery = useConversations();
  const conversations = conversationsQuery.data ?? [];
  const createConversation = useCreateConversation();
  const renameConversation = useRenameConversation();
  const deleteConversation = useDeleteConversation();

  // Open the most recent chat by default, and move away from a chat that no longer exists.
  useEffect(() => {
    if (!conversationsQuery.isSuccess) return;
    if (activeId === null || !conversations.some((c) => c.id === activeId)) {
      const next = conversations[0]?.id ?? null;
      if (next !== activeId) setActiveId(next);
    }
  }, [conversationsQuery.isSuccess, conversations, activeId]);

  const messagesQuery = useConversationMessages(activeId);
  const messages = activeId === null ? [] : messagesQuery.data ?? [];
  const activeConversation = conversations.find((c) => c.id === activeId) ?? null;

  // ----- Sending -----
  const [pending, setPending] = useState<(PendingMessage & { conversationId: number | null }) | null>(null);
  const [revealId, setRevealId] = useState<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const isBusy = !!pending || revealId !== null;

  const sendMessage = async (raw: string) => {
    const content = raw.trim();
    if (!content || isBusy) return;
    const conversationId = activeIdRef.current;
    const file = selectedFile as (File & { serverUrl?: string }) | null;

    setPending({ content, conversationId });
    setInputValue("");
    setSelectedFile(null);
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await fetch("/api/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        signal: controller.signal,
        body: JSON.stringify({
          content,
          role: "user",
          getResponse: true,
          ...(conversationId !== null ? { conversationId } : {}),
          attachment: file
            ? { name: file.name, type: file.type, url: file.serverUrl || `/uploads/${file.name}` }
            : null,
        }),
      });
      await throwIfResNotOk(res, true); // a send the person asked for
      const data: { aiMessage?: { id: number }; conversation?: Conversation } = await res.json();

      const targetId = data.conversation?.id ?? conversationId;
      if (data.conversation) upsertConversation(data.conversation); // new title + moves to the top
      const fresh =
        targetId !== null ? await (await apiRequest("GET", `/api/conversations/${targetId}/messages`)).json() : null;
      // Only jump to the chat (and type out the reply) if the person is still looking at the one they sent from.
      // (The first message of a brand-new guest can create the chat on the server, so the open chat
      // may already have switched from "none" to that new chat while we were waiting.)
      const stillViewing =
        activeIdRef.current === conversationId || (conversationId === null && activeIdRef.current === targetId);
      if (stillViewing && targetId !== null) {
        setActiveId(targetId);
        setRevealId(data.aiMessage?.id ?? null); // set before the messages so the reply starts hidden
      }
      if (targetId !== null) queryClient.setQueryData(conversationMessagesKey(targetId), fresh);
    } catch (error) {
      if ((error as Error)?.name === "AbortError") {
        toast({ title: "Stopped", description: "VOID CHAT stopped answering on this screen." });
      } else {
        setInputValue(content); // give the text back so nothing is lost
        toast({
          title: "Message not sent",
          description: (error as Error)?.message || "Please try again.",
          variant: "destructive",
        });
      }
      if (conversationId !== null) {
        queryClient.invalidateQueries({ queryKey: conversationMessagesKey(conversationId) });
      }
    } finally {
      abortRef.current = null;
      setPending(null);
      queryClient.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith("/api/summary") });
    }
  };

  const stop = () => {
    if (abortRef.current) abortRef.current.abort();
    setRevealId(null); // show the rest of the reply right away
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    sendMessage(inputValue);
  };

  // ----- Chat actions -----
  const closeDrawer = () => setDrawerOpen(false);

  const selectChat = (id: number) => {
    if (id !== activeIdRef.current) {
      setRevealId(null);
      setActiveId(id);
    }
    closeDrawer();
  };

  const newChat = async () => {
    closeDrawer();
    // Already on an empty chat that exists? Stay there instead of making another empty one.
    if (activeIdRef.current !== null && messages.length === 0 && !pending) return;
    try {
      const created = await createConversation.mutateAsync(undefined);
      setRevealId(null);
      setActiveId(created.id);
    } catch (error) {
      toast({ title: "Couldn't start a new chat", description: (error as Error).message, variant: "destructive" });
    }
  };

  const renameChat = async (id: number, title: string) => {
    try {
      await renameConversation.mutateAsync({ id, title });
    } catch (error) {
      toast({ title: "Couldn't rename chat", description: (error as Error).message, variant: "destructive" });
      throw error;
    }
  };

  const deleteChat = async (id: number) => {
    try {
      await deleteConversation.mutateAsync(id);
      if (activeIdRef.current === id) {
        const next = (queryClient.getQueryData<Conversation[]>(["/api/conversations"]) ?? [])[0]?.id ?? null;
        setActiveId(next);
      }
      toast({ title: "Chat deleted" });
    } catch (error) {
      toast({ title: "Couldn't delete chat", description: (error as Error).message, variant: "destructive" });
      throw error;
    }
  };

  const clearChat = async () => {
    if (activeId === null) return;
    try {
      await apiRequest("DELETE", `/api/messages?conversationId=${activeId}`);
      queryClient.setQueryData(conversationMessagesKey(activeId), []);
      queryClient.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith("/api/summary") });
      toast({ title: "Chat cleared" });
    } catch (error) {
      toast({ title: "Couldn't clear chat", description: (error as Error).message, variant: "destructive" });
    } finally {
      setConfirmClear(false);
    }
  };

  const shareChat = async () => {
    const text = messages.map((m) => `${m.role === "user" ? "You" : "VOID CHAT"}: ${m.content}`).join("\n\n");
    try {
      if (navigator.share) {
        await navigator.share({ title: activeConversation?.title ?? "VOID CHAT", text });
      } else {
        await navigator.clipboard.writeText(text);
        toast({ title: "Chat copied", description: "The whole chat was copied to your clipboard." });
      }
    } catch {
      /* the person closed the share sheet */
    }
  };

  const handleFileSelect = async (file: File | null) => {
    setSelectedFile(file);
    if (!file) return;
    try {
      const formData = new FormData();
      formData.append("file", file);
      const response = await fetch("/api/upload", { method: "POST", body: formData, credentials: "include" });
      await throwIfResNotOk(response, true);
      const data = await response.json();
      const withServerPath = new File([file], file.name, { type: file.type }) as File & {
        serverUrl?: string;
        serverFilename?: string;
      };
      withServerPath.serverUrl = data.url;
      withServerPath.serverFilename = data.filename;
      setSelectedFile(withServerPath);
      toast({ title: "File ready", description: `${file.name} is attached. Ask me about it.` });
    } catch (error) {
      console.error("Error uploading file:", error);
      toast({ title: "Upload failed", description: "Please try again.", variant: "destructive" });
      setSelectedFile(null);
    }
  };

  const toggleSidebar = () => {
    setSidebarOpen((open) => {
      localStorage.setItem(SIDEBAR_KEY, open ? "closed" : "open");
      return !open;
    });
  };

  // Close the iPhone drawer with Escape, and when switching to desktop size.
  useEffect(() => {
    if (!drawerOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && closeDrawer();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drawerOpen]);
  useEffect(() => {
    if (isDesktop) setDrawerOpen(false);
  }, [isDesktop]);

  // Swipe left to close the drawer.
  const touchStartX = useRef<number | null>(null);
  const onDrawerTouchStart = (e: React.TouchEvent) => (touchStartX.current = e.touches[0].clientX);
  const onDrawerTouchEnd = (e: React.TouchEvent) => {
    if (touchStartX.current !== null && e.changedTouches[0].clientX - touchStartX.current < -60) closeDrawer();
    touchStartX.current = null;
  };

  const onRevealDone = useCallback(() => setRevealId(null), []);

  const sidebar = (onClose?: () => void) => (
    <ChatSidebar
      conversations={conversations}
      activeId={activeId}
      isLoading={conversationsQuery.isLoading}
      isCreating={createConversation.isPending}
      user={user}
      onSelect={selectChat}
      onNewChat={newChat}
      onRename={renameChat}
      onDelete={deleteChat}
      onSignIn={() => setLocation("/auth?tab=login")}
      onSignUp={() => setLocation("/auth?tab=register")}
      onSignOut={() => logoutMutation.mutate()}
      onClose={onClose}
    />
  );

  const visiblePending = pending && pending.conversationId === activeId ? pending : null;
  const title = activeConversation?.title && messages.length > 0 ? activeConversation.title : null;

  const chatMenu = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="grid h-11 w-11 place-items-center rounded-full text-ink-soft hover:bg-void-700 hover:text-ink md:h-10 md:w-10 md:rounded-xl"
          aria-label="Chat options"
        >
          <MoreHorizontal className="h-5 w-5" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        <DropdownMenuItem className="min-h-11" disabled={messages.length === 0} onSelect={() => setSummaryOpen(true)}>
          <FileText className="mr-2 h-4 w-4" /> Summary
        </DropdownMenuItem>
        <DropdownMenuItem className="min-h-11" disabled={messages.length === 0} onSelect={shareChat}>
          <Share2 className="mr-2 h-4 w-4" /> Share chat
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={messages.length === 0}
          className="min-h-11 text-destructive focus:text-destructive"
          onSelect={() => setConfirmClear(true)}
        >
          <Trash2 className="mr-2 h-4 w-4" /> Clear chat
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );

  const emptyState = (
    <div className="flex flex-1 flex-col items-center justify-center gap-6 pb-10 text-center">
      <VoidOrbMini className="h-14 w-14" />
      <div>
        <h2 className="text-[24px] font-semibold md:text-[28px]">What's on your mind?</h2>
        <p className="mt-2 text-[15px] text-ink-soft">Ask anything. VOID CHAT is free for everyone.</p>
      </div>
      <div className="w-full">
        <ConversationStarters onSelect={setInputValue} />
      </div>
    </div>
  );

  return (
    <div className="flex h-[100dvh] overflow-hidden bg-void-900 text-ink">
      {/* Desktop sidebar */}
      {isDesktop && (
        <aside
          className={cn(
            "shrink-0 overflow-hidden border-r border-void-700 bg-void-850 transition-[width] duration-200 ease-out",
            sidebarOpen ? "w-[300px]" : "w-0 border-r-0",
          )}
          aria-label="Chats"
        >
          <div className="h-full w-[300px]">{sidebar()}</div>
        </aside>
      )}

      {/* Chat */}
      <section className="relative flex min-w-0 flex-1 flex-col bg-[radial-gradient(60%_30%_at_50%_0%,rgba(111,92,246,.10),transparent_70%)]">
        {isDesktop ? (
          <header className="flex items-center justify-between px-6 py-3">
            <div className="flex min-w-0 items-center gap-2">
              <button
                type="button"
                onClick={toggleSidebar}
                className="grid h-10 w-10 place-items-center rounded-xl text-ink-soft hover:bg-void-700 hover:text-ink"
                aria-label={sidebarOpen ? "Hide chats" : "Show chats"}
              >
                <PanelLeft className="h-5 w-5" />
              </button>
              {!sidebarOpen && (
                <button
                  type="button"
                  onClick={newChat}
                  className="grid h-10 w-10 place-items-center rounded-xl text-ink-soft hover:bg-void-700 hover:text-ink"
                  aria-label="New chat"
                >
                  <SquarePen className="h-5 w-5" />
                </button>
              )}
              <div className="truncate pl-1 text-[15px] font-medium text-ink">
                {title ?? (sidebarOpen ? "" : <VoidWordmark className="text-[15px]" />)}
              </div>
            </div>
            {chatMenu}
          </header>
        ) : (
          <header className="flex items-center justify-between border-b border-void-700/80 bg-void-900/90 px-2 pb-2 pt-[max(0.5rem,env(safe-area-inset-top))] backdrop-blur">
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              className="grid h-11 w-11 place-items-center rounded-full text-ink-soft hover:text-ink"
              aria-label="Open chats"
            >
              <Menu className="h-6 w-6" />
            </button>
            <div className="min-w-0 flex-1 truncate px-2 text-center">
              {title ? (
                <span className="text-[15px] font-medium">{title}</span>
              ) : (
                <VoidWordmark className="text-[15px]" />
              )}
            </div>
            <div className="flex items-center">
              <button
                type="button"
                onClick={newChat}
                className="grid h-11 w-11 place-items-center rounded-full text-ink-soft hover:text-ink"
                aria-label="New chat"
              >
                <SquarePen className="h-5 w-5" />
              </button>
              {chatMenu}
            </div>
          </header>
        )}

        <MessageList
          messages={messages}
          isLoading={activeId !== null && messagesQuery.isLoading}
          pending={visiblePending}
          revealId={revealId}
          onRevealDone={onRevealDone}
          textSize={preferences.fontSize}
          spacing={preferences.spacing}
          emptyState={emptyState}
        />

        <div className="bg-gradient-to-t from-void-900 via-void-900 to-transparent px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-2 md:px-8 md:pb-5">
          <MessageInput
            value={inputValue}
            onChange={setInputValue}
            onSubmit={handleSubmit}
            onStop={stop}
            onFileSelect={handleFileSelect}
            isBusy={isBusy}
            selectedFile={selectedFile}
          />
        </div>
      </section>

      {/* iPhone drawer */}
      {!isDesktop && (
        <>
          <div
            className={cn(
              "fixed inset-0 z-40 bg-black/60 backdrop-blur-[2px] transition-opacity duration-200",
              drawerOpen ? "opacity-100" : "pointer-events-none opacity-0",
            )}
            onClick={closeDrawer}
            aria-hidden="true"
          />
          <aside
            className={cn(
              "fixed inset-y-0 left-0 z-50 w-[316px] max-w-[85vw] border-r border-void-600 bg-void-850 pt-[env(safe-area-inset-top)] shadow-[20px_0_60px_rgba(0,0,0,.7)] transition-transform duration-200 ease-out motion-reduce:transition-none",
              drawerOpen ? "translate-x-0" : "-translate-x-full",
            )}
            aria-label="Chats"
            aria-hidden={!drawerOpen}
            // @ts-expect-error inert is a valid HTML attribute (React 18 types don't know it yet)
            inert={drawerOpen ? undefined : ""}
            onTouchStart={onDrawerTouchStart}
            onTouchEnd={onDrawerTouchEnd}
          >
            {sidebar(closeDrawer)}
          </aside>
        </>
      )}

      <Dialog open={summaryOpen} onOpenChange={setSummaryOpen}>
        <DialogContent className="max-h-[80dvh] overflow-y-auto border-void-600 bg-void-850">
          <DialogHeader>
            <DialogTitle>Chat summary</DialogTitle>
          </DialogHeader>
          {summaryOpen && <ConversationSummary expanded conversationId={activeId} />}
        </DialogContent>
      </Dialog>

      <AlertDialog open={confirmClear} onOpenChange={setConfirmClear}>
        <AlertDialogContent className="border-void-600 bg-void-850">
          <AlertDialogHeader>
            <AlertDialogTitle>Clear this chat?</AlertDialogTitle>
            <AlertDialogDescription>All messages in this chat will be removed. This can't be undone.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={clearChat} className="bg-destructive text-white hover:bg-destructive/90">
              Clear chat
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
