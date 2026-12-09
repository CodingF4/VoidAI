import { useEffect, useRef, useState } from "react";
import { ArrowUp, Paperclip, Square, X } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { FileUpload } from "./file-upload";
import { cn } from "@/lib/utils";

interface MessageInputProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: (e: React.FormEvent) => void;
  /** Stop waiting for / typing out the current reply. */
  onStop?: () => void;
  onFileSelect?: (file: File | null) => void;
  /** True while VOID CHAT is answering (waiting or typing out). Shows the Stop button. */
  isBusy: boolean;
  selectedFile?: File | null;
}

export function MessageInput({
  value,
  onChange,
  onSubmit,
  onStop,
  onFileSelect,
  isBusy,
  selectedFile,
}: MessageInputProps) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const formatSize = (bytes: number) =>
    bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

  // Grow the box with the text (1 to about 6 lines).
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 168)}px`;
  }, [value]);

  const canSend = !isBusy && value.trim().length > 0;

  return (
    <form onSubmit={onSubmit} className="mx-auto w-full max-w-3xl">
      {selectedFile && (
        <div className="mb-2 flex items-center gap-2 rounded-xl border border-void-600 bg-void-800 px-3 py-2 text-[14px]">
          <Paperclip className="h-4 w-4 shrink-0 text-glow" />
          <span className="min-w-0 flex-1 truncate">
            <span className="font-medium">{selectedFile.name}</span>
            <span className="ml-2 text-ink-mute">({formatSize(selectedFile.size)})</span>
          </span>
          <button
            type="button"
            className="grid h-11 w-11 place-items-center rounded-lg text-ink-mute hover:bg-void-700 hover:text-ink"
            onClick={() => onFileSelect?.(null)}
            aria-label="Remove file"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}
      <div className="flex items-end gap-2 rounded-[26px] border border-void-500 bg-void-800 p-2 pl-2 shadow-[0_10px_40px_-12px_rgba(0,0,0,.9)] transition-colors focus-within:border-glow">
        <Dialog open={uploadOpen} onOpenChange={setUploadOpen}>
          <DialogTrigger asChild>
            <button
              type="button"
              className="grid h-11 w-11 shrink-0 place-items-center rounded-full text-ink-soft hover:bg-void-700 hover:text-ink"
              aria-label="Attach file"
            >
              <Paperclip className="h-5 w-5" />
            </button>
          </DialogTrigger>
          <DialogContent className="border-void-600 bg-void-850">
            <DialogHeader>
              <DialogTitle>Upload a file</DialogTitle>
            </DialogHeader>
            <FileUpload
              onFileSelect={(file) => {
                onFileSelect?.(file);
                setUploadOpen(false); // close the dialog once a file is chosen
              }}
            />
          </DialogContent>
        </Dialog>
        <textarea
          ref={ref}
          rows={1}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              if (canSend) onSubmit(e as unknown as React.FormEvent);
            }
          }}
          placeholder={
            isBusy ? "VOID CHAT is writing…" : selectedFile ? "Ask about this file…" : "Message VOID CHAT"
          }
          className="max-h-[168px] min-h-[44px] flex-1 resize-none bg-transparent py-2 text-[16px] leading-6 text-ink placeholder:text-ink-mute focus:outline-none"
          aria-label="Message"
        />
        {isBusy ? (
          <button
            type="button"
            onClick={onStop}
            className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-ink text-void-900 transition hover:bg-white"
            aria-label="Stop"
          >
            <Square className="h-4 w-4 fill-current" />
          </button>
        ) : (
          <button
            type="submit"
            disabled={!canSend}
            className={cn(
              "grid h-11 w-11 shrink-0 place-items-center rounded-full bg-glow-strong text-white transition",
              canSend ? "shadow-glow hover:bg-glow" : "opacity-40",
            )}
            aria-label="Send message"
          >
            <ArrowUp className="h-5 w-5" />
          </button>
        )}
      </div>
      <p className="mt-2 text-center text-[12px] text-ink-mute">
        VOID CHAT can make mistakes. Free for everyone.
      </p>
    </form>
  );
}
