import { useEffect, useRef, useState } from "react";
import type { Message } from "@shared/schema";
import { Check, Copy } from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { VoidOrbMini } from "@/components/brand/void-orb";
import { cn } from "@/lib/utils";

/** A message shown before the server has saved it (no id yet). */
export interface PendingMessage {
  content: string;
}

interface MessageListProps {
  messages: Message[];
  isLoading: boolean;
  /** Waiting for the AI to answer: shows the user's text and a typing indicator. */
  pending?: PendingMessage | null;
  /** Id of the assistant message that should be "typed out" on screen right now. */
  revealId?: number | null;
  onRevealDone?: () => void;
  textSize?: "small" | "medium" | "large";
  spacing?: "compact" | "comfortable" | "spacious";
  emptyState?: React.ReactNode;
}

const TEXT_SIZE = {
  small: "text-[15px]",
  medium: "text-[16px]",
  large: "text-[18px]",
};
const GAP = {
  compact: "space-y-3",
  comfortable: "space-y-5 md:space-y-6",
  spacious: "space-y-7 md:space-y-8",
};

const prefersReducedMotion = () =>
  typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

export function MessageList({
  messages,
  isLoading,
  pending,
  revealId,
  onRevealDone,
  textSize = "medium",
  spacing = "comfortable",
  emptyState,
}: MessageListProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);

  const scrollToBottom = (smooth = true) => {
    const el = scrollRef.current;
    if (el && stickToBottom.current) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
  };

  // Follow new messages, but stop following if the person scrolled up to read.
  useEffect(() => {
    stickToBottom.current = true;
    scrollToBottom();
  }, [messages.length, !!pending]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  const size = TEXT_SIZE[textSize] ?? TEXT_SIZE.medium;
  const showEmpty = !isLoading && messages.length === 0 && !pending;

  return (
    <div
      ref={scrollRef}
      onScroll={onScroll}
      className="scrollbar-thin flex-1 min-h-0 overflow-y-auto overscroll-contain"
    >
      <div className="mx-auto flex min-h-full w-full max-w-3xl flex-col justify-end px-4 pb-4 pt-6 md:px-8">
        {isLoading && (
          <div className="space-y-4" aria-label="Loading chat">
            <div className="h-14 w-2/3 animate-pulse rounded-[22px] bg-void-800" />
            <div className="ml-auto h-12 w-1/2 animate-pulse rounded-[22px] bg-void-800" />
          </div>
        )}
        {showEmpty && emptyState}
        <div className={cn("flex flex-col", GAP[spacing] ?? GAP.comfortable)}>
          {messages.map((m) =>
            m.role === "assistant" ? (
              <AssistantBubble
                key={m.id}
                content={m.content}
                size={size}
                reveal={m.id === revealId}
                onRevealDone={onRevealDone}
                onGrow={() => scrollToBottom(false)}
              />
            ) : (
              <UserBubble key={m.id} content={m.content} size={size} />
            ),
          )}
          {pending && (
            <>
              <UserBubble content={pending.content} size={size} />
              <TypingBubble />
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function UserBubble({ content, size }: { content: string; size: string }) {
  return (
    <div className="flex justify-end animate-fade-up">
      <div
        className={cn(
          "max-w-[85%] whitespace-pre-wrap break-words rounded-[22px] rounded-br-md bg-gradient-to-b from-glow-strong to-glow-deep px-4 py-3 leading-[1.55] text-white shadow-[0_6px_24px_-10px_rgba(111,92,246,.7)] md:max-w-[70%]",
          size,
        )}
      >
        {content}
      </div>
    </div>
  );
}

function AssistantBubble({
  content,
  size,
  reveal,
  onRevealDone,
  onGrow,
}: {
  content: string;
  size: string;
  reveal?: boolean;
  onRevealDone?: () => void;
  onGrow?: () => void;
}) {
  const [shown, setShown] = useState(() => (reveal && !prefersReducedMotion() ? 0 : content.length));
  const [copied, setCopied] = useState(false);
  const typing = shown < content.length;

  // The server sends the whole reply at once, so we "type it out" quickly on screen.
  useEffect(() => {
    if (!reveal) {
      setShown(content.length);
      return;
    }
    if (prefersReducedMotion()) {
      setShown(content.length);
      onRevealDone?.();
      return;
    }
    // Finish in about 1.5–3 seconds no matter how long the reply is.
    const step = Math.max(3, Math.ceil(content.length / 120));
    let n = 0;
    setShown(0);
    const id = window.setInterval(() => {
      n = Math.min(content.length, n + step);
      setShown(n);
      onGrow?.();
      if (n >= content.length) {
        window.clearInterval(id);
        onRevealDone?.();
      }
    }, 22);
    return () => window.clearInterval(id);
  }, [reveal, content]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard not available */
    }
  };

  return (
    <div className="flex items-start gap-3 animate-fade-up">
      <VoidOrbMini className="mt-1" />
      <div className="min-w-0 max-w-[92%] md:max-w-[78%]">
        <div
          className={cn(
            "void-md break-words rounded-[22px] rounded-tl-md border border-void-600/70 bg-void-800 px-4 py-3.5 leading-[1.65] text-ink",
            typing && "void-md--typing",
            size,
          )}
          aria-live={reveal ? "polite" : undefined}
        >
          <ReactMarkdown
            remarkPlugins={[remarkGfm]}
            components={{
              a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noopener noreferrer" />,
              // Code blocks render as <pre><code>: put the box styling on the <pre> only,
              // and drop the inline-code chip from the code inside it.
              pre: ({ node: _node, ...props }) => <pre {...props} />,
              code: ({ node: _node, className, children, ...props }) => {
                const isBlock = /language-/.test(className || "") || String(children).includes("\n");
                return (
                  <code className={isBlock ? "void-md-codeblock" : className} {...props}>
                    {children}
                  </code>
                );
              },
            }}
          >
            {content.slice(0, shown)}
          </ReactMarkdown>
        </div>
        {!typing && (
          <div className="mt-1.5 flex gap-1 text-ink-mute">
            <button
              type="button"
              onClick={copy}
              className="grid h-11 w-11 place-items-center rounded-lg hover:bg-void-700 hover:text-ink"
              aria-label="Copy reply"
            >
              {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function TypingBubble() {
  return (
    <div className="flex items-start gap-3 animate-fade-up" role="status" aria-label="VOID CHAT is thinking">
      <VoidOrbMini className="mt-1" />
      <div className="rounded-[22px] rounded-tl-md border border-void-600/70 bg-void-800 px-5 py-4">
        <div className="flex items-center gap-1.5">
          <span className="h-2 w-2 animate-bounce rounded-full bg-glow/70 [animation-delay:-0.3s]" />
          <span className="h-2 w-2 animate-bounce rounded-full bg-glow/70 [animation-delay:-0.15s]" />
          <span className="h-2 w-2 animate-bounce rounded-full bg-glow/70" />
        </div>
      </div>
    </div>
  );
}
