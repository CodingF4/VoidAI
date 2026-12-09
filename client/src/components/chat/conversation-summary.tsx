import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Loader2, BookOpen } from "lucide-react";
import { Button } from "@/components/ui/button";

interface SummaryResponse {
  summary: string;
  keyInsights: string[];
}

interface ConversationSummaryProps {
  expanded?: boolean;
  /** Which chat to summarize. Without it the server uses the most recent chat. */
  conversationId?: number | null;
}

/** Shown when there is no summary: says why (the server's message when it failed) and offers a retry. */
function SummaryUnavailable({ isError, message, onRetry }: { isError: boolean; message?: string; onRetry: () => void }) {
  return (
    <div className="text-center text-muted-foreground space-y-3 px-4">
      <p>{isError ? message || "The summary couldn't be loaded." : "No conversation summary available"}</p>
      {isError && (
        <Button variant="outline" size="sm" onClick={onRetry}>
          Try again
        </Button>
      )}
    </div>
  );
}

export function ConversationSummary({ expanded = false, conversationId }: ConversationSummaryProps) {
  const [isOpen, setIsOpen] = useState(false);

  const { data: summary, isLoading, isError, error, refetch } = useQuery<SummaryResponse>({
    queryKey: [conversationId ? `/api/summary?conversationId=${conversationId}` : "/api/summary"],
    enabled: expanded, // Auto-fetch when expanded in sidebar
  });

  const handleOpen = () => {
    setIsOpen(true);
    refetch();
  };

  // If expanded, render directly in the sidebar
  if (expanded) {
    if (isLoading) {
      return (
        <div className="flex items-center justify-center py-8">
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
        </div>
      );
    }

    if (!summary) {
      return <SummaryUnavailable isError={isError} message={error?.message} onRetry={() => refetch()} />;
    }

    return (
      <ScrollArea className="h-[calc(100vh-12rem)]">
        <div className="space-y-6">
          <div>
            <h3 className="text-lg font-semibold mb-2 px-4">Summary</h3>
            <p className="text-muted-foreground px-4">{summary.summary}</p>
          </div>
          <div>
            <h3 className="text-lg font-semibold mb-2 px-4">Key Insights</h3>
            <ul className="list-disc pl-8 pr-4 space-y-2">
              {summary.keyInsights.map((insight, index) => (
                <li key={index} className="text-muted-foreground">
                  {insight}
                </li>
              ))}
            </ul>
          </div>
        </div>
      </ScrollArea>
    );
  }

  // If not expanded, render as a sheet (modal)
  return (
    <Sheet open={isOpen} onOpenChange={setIsOpen}>
      <SheetTrigger asChild>
        <Button
          variant="outline"
          size="icon"
          className="h-9 w-9 rounded-full"
          onClick={handleOpen}
        >
          <BookOpen className="h-[1.2rem] w-[1.2rem]" />
          <span className="sr-only">View conversation summary</span>
        </Button>
      </SheetTrigger>
      <SheetContent>
        <SheetHeader>
          <SheetTitle>Conversation Summary</SheetTitle>
        </SheetHeader>
        <ScrollArea className="h-[calc(100vh-8rem)] mt-4">
          {isLoading ? (
            <div className="flex items-center justify-center h-full">
              <Loader2 className="h-8 w-8 animate-spin text-primary" />
            </div>
          ) : summary ? (
            <div className="space-y-6">
              <div>
                <h3 className="text-lg font-semibold mb-2 px-4">Summary</h3>
                <p className="text-muted-foreground px-4">{summary.summary}</p>
              </div>
              <div>
                <h3 className="text-lg font-semibold mb-2 px-4">Key Insights</h3>
                <ul className="list-disc pl-8 pr-4 space-y-2">
                  {summary.keyInsights.map((insight, index) => (
                    <li key={index} className="text-muted-foreground">
                      {insight}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          ) : (
            <SummaryUnavailable isError={isError} message={error?.message} onRetry={() => refetch()} />
          )}
        </ScrollArea>
      </SheetContent>
    </Sheet>
  );
}