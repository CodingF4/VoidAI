import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Card } from "@/components/ui/card";
import { Loader2, Sparkles } from "lucide-react";

interface StarterSuggestion {
  text: string;
  category: string;
}

export function ConversationStarters({ onSelect }: { onSelect: (text: string) => void }) {
  const [showSuggestions, setShowSuggestions] = useState(false);

  const { data: suggestions = [], isLoading } = useQuery<StarterSuggestion[]>({
    queryKey: ["/api/suggestions"],
    enabled: showSuggestions,
  });

  if (!showSuggestions) {
    return (
      <button
        type="button"
        className="mx-auto flex items-center justify-center gap-2 rounded-full border border-void-500 bg-void-800 px-5 py-3 text-[15px] font-medium text-ink-soft transition hover:border-glow/50 hover:text-ink"
        onClick={() => setShowSuggestions(true)}
      >
        <Sparkles className="h-4 w-4 text-glow" />
        Give me some ideas
      </button>
    );
  }

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-8">
        <Loader2 className="h-6 w-6 animate-spin" />
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 gap-3 text-left md:grid-cols-2">
      {suggestions.map((suggestion, index) => (
        <Card
          key={index}
          className="cursor-pointer rounded-2xl border-void-600 bg-void-800 p-4 text-left transition-colors hover:border-glow/40 hover:bg-void-700"
          onClick={() => {
            onSelect(suggestion.text);
            setShowSuggestions(false);
          }}
        >
          <p className="text-[15px] leading-snug text-ink">{suggestion.text}</p>
          <span className="text-xs text-muted-foreground mt-1 block">
            {suggestion.category}
          </span>
        </Card>
      ))}
    </div>
  );
}
