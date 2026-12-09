import { useState } from "react";
import { Link } from "wouter";
import type { Conversation, User } from "@shared/schema";
import { MoreHorizontal, Pencil, Plus, Search, Trash2, UserRound, X, Loader2 } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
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
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PersonalizationSettings } from "@/components/chat/personalization-settings";
import { VoidOrbMini, VoidWordmark } from "@/components/brand/void-orb";
import { groupConversations } from "@/hooks/use-conversations";
import { cn } from "@/lib/utils";

interface ChatSidebarProps {
  conversations: Conversation[];
  activeId: number | null;
  isLoading?: boolean;
  isCreating?: boolean;
  user: User | null | undefined;
  onSelect: (id: number) => void;
  onNewChat: () => void;
  onRename: (id: number, title: string) => Promise<unknown>;
  onDelete: (id: number) => Promise<unknown>;
  onSignIn: () => void;
  onSignUp: () => void;
  onSignOut: () => void;
  /** Shown on iPhone, where the sidebar is a drawer. */
  onClose?: () => void;
}

export function ChatSidebar({
  conversations,
  activeId,
  isLoading,
  isCreating,
  user,
  onSelect,
  onNewChat,
  onRename,
  onDelete,
  onSignIn,
  onSignUp,
  onSignOut,
  onClose,
}: ChatSidebarProps) {
  const [query, setQuery] = useState("");
  const [renaming, setRenaming] = useState<Conversation | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [deleting, setDeleting] = useState<Conversation | null>(null);
  const [busy, setBusy] = useState(false);

  const filtered = query.trim()
    ? conversations.filter((c) => c.title.toLowerCase().includes(query.trim().toLowerCase()))
    : conversations;
  const groups = groupConversations(filtered);

  const submitRename = async () => {
    if (!renaming || !renameValue.trim()) return;
    setBusy(true);
    try {
      await onRename(renaming.id, renameValue.trim());
      setRenaming(null);
    } finally {
      setBusy(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    setBusy(true);
    try {
      await onDelete(deleting.id);
      setDeleting(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center justify-between px-4 pb-4 pt-5">
        <div className="flex items-center gap-2.5">
          <VoidOrbMini />
          <VoidWordmark className="text-[17px]" />
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="grid h-11 w-11 place-items-center rounded-full bg-void-700 text-ink-soft hover:text-ink"
            aria-label="Close chats"
          >
            <X className="h-5 w-5" />
          </button>
        )}
      </div>

      <div className="px-4">
        <button
          type="button"
          onClick={onNewChat}
          disabled={isCreating}
          className="flex w-full items-center justify-center gap-2 rounded-xl bg-glow-strong py-3 text-[15px] font-semibold text-white shadow-glow transition hover:bg-glow disabled:opacity-60"
        >
          {isCreating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
          New chat
        </button>
      </div>

      {conversations.length > 4 && (
        <div className="px-4 pt-3">
          <label className="flex items-center gap-2 rounded-xl border border-void-600 bg-void-850 px-3 py-2.5 text-ink-mute focus-within:border-glow">
            <Search className="h-4 w-4 shrink-0" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search chats"
              className="w-full bg-transparent text-[16px] text-ink placeholder:text-ink-mute focus:outline-none md:text-[15px]"
            />
          </label>
        </div>
      )}

      <nav className="scrollbar-thin flex-1 min-h-0 space-y-5 overflow-y-auto px-3 pb-4 pt-5" aria-label="Your chats">
        {isLoading && (
          <div className="flex justify-center py-6 text-ink-mute">
            <Loader2 className="h-5 w-5 animate-spin" />
          </div>
        )}
        {!isLoading && conversations.length === 0 && (
          <p className="px-3 text-[14px] leading-relaxed text-ink-mute">
            Your chats will show up here after you send a message.
          </p>
        )}
        {!isLoading && conversations.length > 0 && groups.length === 0 && (
          <p className="px-3 text-[14px] text-ink-mute">No chats match "{query}".</p>
        )}
        {groups.map((group) => (
          <div key={group.label}>
            <div className="px-3 pb-1.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-ink-mute">
              {group.label}
            </div>
            <ul className="space-y-0.5">
              {group.items.map((c) => {
                const active = c.id === activeId;
                return (
                  <li key={c.id} className="group relative">
                    <button
                      type="button"
                      onClick={() => onSelect(c.id)}
                      aria-current={active ? "page" : undefined}
                      className={cn(
                        "flex w-full items-center rounded-xl border py-2.5 pl-3 pr-11 text-left text-[15px] transition-colors",
                        active
                          ? "border-glow/30 bg-glow-soft text-ink"
                          : "border-transparent text-ink-soft hover:bg-void-700 hover:text-ink",
                      )}
                    >
                      <span className="truncate">{c.title}</span>
                    </button>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <button
                          type="button"
                          className={cn(
                            "absolute right-0 top-1/2 grid h-11 w-11 -translate-y-1/2 place-items-center rounded-lg text-ink-mute hover:text-ink",
                            "md:opacity-0 md:group-hover:opacity-100 md:focus:opacity-100 md:data-[state=open]:opacity-100",
                            active && "md:opacity-100",
                          )}
                          aria-label={`Options for ${c.title}`}
                        >
                          <span className="grid h-8 w-8 place-items-center rounded-lg hover:bg-void-600"><MoreHorizontal className="h-4 w-4" /></span>
                        </button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-40">
                        <DropdownMenuItem
                          className="min-h-11"
                          onSelect={() => {
                            setRenameValue(c.title);
                            setRenaming(c);
                          }}
                        >
                          <Pencil className="mr-2 h-4 w-4" /> Rename
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          className="min-h-11 text-destructive focus:text-destructive"
                          onSelect={() => setDeleting(c)}
                        >
                          <Trash2 className="mr-2 h-4 w-4" /> Delete
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>

      <div className="p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
        <div className="rounded-2xl border border-void-600 bg-void-850 p-3.5">
          <div className="flex items-center gap-3">
            <div className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-void-600 text-ink-soft">
              <UserRound className="h-4 w-4" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[14px] font-semibold">
                {user?.isGuest ? "Guest" : user?.username ?? "Guest"}
              </div>
              <div className="text-[12px] text-ink-mute">
                {user?.isGuest ? "Free, no account needed" : user?.isAdmin ? "Admin" : "Free account"}
              </div>
            </div>
            <PersonalizationSettings triggerClassName="h-11 w-11" />
          </div>
          {user?.isGuest ? (
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                onClick={onSignIn}
                className="flex-1 inline-flex items-center justify-center rounded-lg border border-void-500 min-h-11 text-[13px] font-medium text-ink hover:bg-void-700"
              >
                Sign in
              </button>
              <button
                type="button"
                onClick={onSignUp}
                className="flex-1 inline-flex items-center justify-center rounded-lg bg-void-600 min-h-11 text-[13px] font-medium text-ink hover:bg-void-500"
              >
                Sign up free
              </button>
            </div>
          ) : (
            <div className="mt-3 flex gap-2">
              <Link
                href="/profile"
                className="flex-1 inline-flex items-center justify-center rounded-lg border border-void-500 min-h-11 text-center text-[13px] font-medium text-ink hover:bg-void-700"
              >
                Profile
              </Link>
              <button
                type="button"
                onClick={onSignOut}
                className="flex-1 inline-flex items-center justify-center rounded-lg bg-void-600 min-h-11 text-[13px] font-medium text-ink hover:bg-void-500"
              >
                Sign out
              </button>
            </div>
          )}
        </div>
      </div>

      <Dialog open={!!renaming} onOpenChange={(o) => !o && setRenaming(null)}>
        <DialogContent className="border-void-600 bg-void-850 sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Rename chat</DialogTitle>
          </DialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              submitRename();
            }}
          >
            <Input
              autoFocus
              value={renameValue}
              maxLength={100}
              onChange={(e) => setRenameValue(e.target.value)}
              className="h-12 text-[16px]"
              aria-label="Chat name"
            />
            <DialogFooter className="mt-4 gap-2">
              <Button type="button" variant="ghost" onClick={() => setRenaming(null)}>
                Cancel
              </Button>
              <Button type="submit" disabled={busy || !renameValue.trim()}>
                {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Save
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent className="border-void-600 bg-void-850">
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this chat?</AlertDialogTitle>
            <AlertDialogDescription>
              "{deleting?.title}" and all of its messages will be deleted. This can't be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                confirmDelete();
              }}
              disabled={busy}
              className="bg-destructive text-white hover:bg-destructive/90"
            >
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
