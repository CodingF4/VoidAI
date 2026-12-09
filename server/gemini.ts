import { GoogleGenerativeAI } from "@google/generative-ai";
import fs from "fs/promises";

const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";

function getClient(): GoogleGenerativeAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is not configured. Add your Google AI Studio API key to continue.");
  }
  return new GoogleGenerativeAI(apiKey);
}

const VOID_PERSONA = `You are VOID, the friendly and helpful AI assistant of VOID CHAT, a free AI chat website.

- Write in natural English with normal spacing and punctuation between words.
- Use Markdown (bold, lists, code blocks) when it makes an answer clearer.
- Keep a warm, conversational tone, and say so when you are not sure about something.`;

type ChatMessage = { role: string; content: string };

/** Longest reply VOID can write in one go (was 300, later 1024; both could cut answers off mid-sentence). */
const CHAT_MAX_OUTPUT_TOKENS = 2048;

const TRUNCATED_NOTE = "\n\n_(This reply was cut short because it reached the length limit. Ask me to continue.)_";

/** Error whose message is safe to show to users. The real cause is logged on the server. */
export class AIServiceError extends Error {
  status = 502;
  constructor(message = "VOID couldn't answer right now. Please try again in a moment.") {
    super(message);
    this.name = "AIServiceError";
  }
}

function toGeminiContents(messages: ChatMessage[]): Array<{ role: "user" | "model"; parts: Array<{ text: string }> }> {
  const contents: Array<{ role: "user" | "model"; parts: Array<{ text: string }> }> = [];

  for (const msg of messages) {
    if (msg.role === "system") continue;
    const role: "user" | "model" = msg.role === "assistant" ? "model" : "user";
    const last = contents[contents.length - 1];
    if (last && last.role === role) {
      last.parts[0].text += "\n\n" + (msg.content || "");
    } else {
      contents.push({ role, parts: [{ text: msg.content || "" }] });
    }
  }

  if (contents.length && contents[0].role !== "user") {
    contents.unshift({ role: "user", parts: [{ text: "Hello" }] });
  }

  return contents;
}

function getGenerativeModel(options?: { systemInstruction?: string; json?: boolean; maxOutputTokens?: number; temperature?: number }) {
  const genAI = getClient();
  return genAI.getGenerativeModel({
    model: GEMINI_MODEL,
    systemInstruction: options?.systemInstruction,
    generationConfig: {
      temperature: options?.temperature ?? 0.8,
      maxOutputTokens: options?.maxOutputTokens ?? CHAT_MAX_OUTPUT_TOKENS,
      ...(options?.json ? { responseMimeType: "application/json" } : {}),
    },
  });
}

export async function generateResponse(messages: ChatMessage[]): Promise<string> {
  try {
    console.log(`Generating response with Gemini model ${GEMINI_MODEL}...`);
    const model = getGenerativeModel({
      systemInstruction: VOID_PERSONA,
      temperature: 0.8,
      maxOutputTokens: CHAT_MAX_OUTPUT_TOKENS,
    });
    const contents = toGeminiContents(messages);
    if (!contents.length) {
      return "Hello! How can I help you today?";
    }
    const result = await model.generateContent({ contents });
    const candidate = result.response.candidates?.[0];
    const finishReason = candidate?.finishReason;
    let text = "";
    try {
      text = result.response.text() || "";
    } catch (textError) {
      // The SDK throws when a reply was blocked (e.g. safety). Treat it as no reply.
      console.error("Gemini response had no readable text:", textError);
    }

    if (!text.trim()) {
      console.error("Gemini returned an empty reply. finishReason:", finishReason, "promptFeedback:", result.response.promptFeedback);
      if (finishReason === "SAFETY" || finishReason === "RECITATION" || result.response.promptFeedback?.blockReason) {
        throw new AIServiceError("VOID can't answer that one. Try asking in a different way.");
      }
      throw new AIServiceError();
    }

    if (finishReason === "MAX_TOKENS") {
      console.warn("Gemini reply hit the output token limit and was cut short.");
      return text.trimEnd() + TRUNCATED_NOTE;
    }
    return text;
  } catch (error: any) {
    if (error instanceof AIServiceError) throw error;
    console.error("Gemini API error:", error);
    // Let the route report a real error instead of saving a fake "assistant" message.
    throw new AIServiceError();
  }
}

export async function generateSummary(messages: ChatMessage[]): Promise<{
  summary: string;
  keyInsights: string[];
}> {
  try {
    const model = getGenerativeModel({
      systemInstruction:
        "You are an expert at summarizing conversations. Analyze the following conversation and provide a concise summary and key insights. Format your response as JSON with 'summary' and 'keyInsights' fields. The summary should be a paragraph, and keyInsights should be an array of short, important points.",
      json: true,
      temperature: 0.7,
      maxOutputTokens: 1024,
    });
    const result = await model.generateContent(JSON.stringify(messages));
    const parsed = JSON.parse(result.response.text() || "{}");
    return {
      summary: parsed.summary || "Could not generate summary.",
      keyInsights: parsed.keyInsights || [],
    };
  } catch (error: any) {
    console.error("Gemini Summary API error:", error);
    throw new Error(`Failed to generate conversation summary. Error: ${error.message}`);
  }
}

export async function generateSuggestions(): Promise<Array<{ text: string; category: string }>> {
  const fallback = [
    { text: "What interests you about AI and technology?", category: "Technology" },
    { text: "What's the most fascinating thing you've learned lately?", category: "Learning" },
    { text: "How do you think the future of work will look like?", category: "Future" },
    { text: "What's a skill you'd love to develop?", category: "Personal Growth" },
  ];

  try {
    const model = getGenerativeModel({
      systemInstruction: `Generate 4 engaging conversation starters. Format the response as JSON with this exact structure:
{
  "suggestions": [
    { "text": "conversation starter text", "category": "category name" }
  ]
}`,
      json: true,
      temperature: 0.8,
      maxOutputTokens: 1024,
    });
    const result = await model.generateContent("Generate 4 engaging conversation starters.");
    const parsed = JSON.parse(result.response.text() || "{}");
    if (!parsed.suggestions || !Array.isArray(parsed.suggestions)) {
      return fallback;
    }
    return parsed.suggestions.map((suggestion: { text: string; category: string }) => ({
      text: suggestion.text,
      category: suggestion.category,
    }));
  } catch (error: any) {
    console.error("Gemini Suggestions API error:", error);
    return fallback;
  }
}

export async function analyzeTopicConnections(messages: ChatMessage[]): Promise<{
  topics: string[];
  connections: Array<{
    topic: string;
    relatedMessages: string[];
    sentiment: string;
  }>;
}> {
  try {
    const model = getGenerativeModel({
      systemInstruction: `Analyze the conversation history and identify key topics and their connections. Format the response as JSON with this exact structure:
{
  "topics": ["topic1", "topic2"],
  "connections": [
    {
      "topic": "topic name",
      "relatedMessages": ["relevant message 1", "relevant message 2"],
      "sentiment": "positive/neutral/negative"
    }
  ]
}`,
      json: true,
      temperature: 0.7,
      maxOutputTokens: 1024,
    });
    const result = await model.generateContent(JSON.stringify(messages));
    const parsed = JSON.parse(result.response.text() || "{}");
    if (!parsed.topics || !parsed.connections) {
      return { topics: [], connections: [] };
    }
    return {
      topics: parsed.topics.map((topic: string) => topic),
      connections: parsed.connections.map(
        (connection: { topic: string; relatedMessages: string[]; sentiment: string }) => ({
          topic: connection.topic,
          relatedMessages: (connection.relatedMessages || []).map((msg: string) => msg),
          sentiment: connection.sentiment,
        }),
      ),
    };
  } catch (error: any) {
    console.error("Gemini Topic Analysis error:", error);
    throw new Error(`Failed to analyze topic connections. Error: ${error.message}`);
  }
}

export async function analyzeTrends(messages: ChatMessage[]): Promise<{
  topicTrends: Array<{ topic: string; frequency: number; timestamp: string }>;
  sentimentTrends: Array<{ timestamp: string; sentiment: number; messageCount: number }>;
  engagementScore: number;
}> {
  try {
    const model = getGenerativeModel({
      systemInstruction: `Analyze the conversation history and provide trend analysis in the following JSON format:
{
  "topicTrends": [
    {
      "topic": "string - the topic being discussed",
      "frequency": "number - how often this topic appears",
      "timestamp": "string - ISO timestamp when this topic was discussed"
    }
  ],
  "sentimentTrends": [
    {
      "timestamp": "string - ISO timestamp of the messages",
      "sentiment": "number - sentiment score between -1 and 1",
      "messageCount": "number - number of messages in this time period"
    }
  ],
  "engagementScore": "number - overall engagement score between 0 and 1 based on message frequency, sentiment variation, and topic diversity"
}`,
      json: true,
      temperature: 0.7,
      maxOutputTokens: 1024,
    });
    const result = await model.generateContent(JSON.stringify(messages));
    const parsed = JSON.parse(result.response.text() || "{}");
    return {
      topicTrends: parsed.topicTrends
        ? parsed.topicTrends.map((trend: { topic: string; frequency: number; timestamp: string }) => ({
            ...trend,
            topic: (trend.topic),
          }))
        : [],
      sentimentTrends: parsed.sentimentTrends || [],
      engagementScore: parsed.engagementScore || 0,
    };
  } catch (error: any) {
    console.error("Gemini Trend Analysis error:", error);
    throw new Error(`Failed to analyze conversation trends. Error: ${error.message}`);
  }
}

export async function processFileWithAI(filePath: string, fileType: string, userQuery: string): Promise<string> {
  try {
    console.log(`Processing file: ${filePath} (${fileType}) with query: ${userQuery}`);
    if (fileType.startsWith("image/")) {
      return await analyzeImageFile(filePath, fileType, userQuery);
    }
    if (fileType === "application/pdf") {
      return await analyzePdfFile(filePath, userQuery);
    }
    if (
      fileType === "application/msword" ||
      fileType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    ) {
      return await analyzeDocumentFile(filePath, userQuery);
    }
    if (fileType === "text/plain") {
      return await analyzeTextFile(filePath, userQuery);
    }
    throw new Error(`Unsupported file type: ${fileType}`);
  } catch (error: any) {
    console.error("File processing error:", error);
    throw new Error(`Failed to process file: ${error.message}`);
  }
}

async function analyzeImageFile(filePath: string, fileType: string, userQuery: string): Promise<string> {
  try {
    await fs.access(filePath);
    const imageBuffer = await fs.readFile(filePath);
    const base64Image = imageBuffer.toString("base64");
    const mimeType = fileType || "image/jpeg";

    const model = getGenerativeModel({
      systemInstruction: "You are an expert at analyzing images. Provide detailed and helpful information about the image.",
      maxOutputTokens: 1000,
      temperature: 0.7,
    });

    const result = await model.generateContent([
      { text: userQuery || "Analyze this image and describe what you see in detail." },
      { inlineData: { mimeType, data: base64Image } },
    ]);

    return result.response.text() || "I couldn't analyze this image properly.";
  } catch (error: any) {
    console.error("Image analysis error:", error);
    throw new Error(`Failed to analyze image: ${error.message}`);
  }
}

async function analyzeTextFile(filePath: string, userQuery: string): Promise<string> {
  try {
    await fs.access(filePath);
    const textContent = await fs.readFile(filePath, "utf8");
    const maxLength = 24000;
    const truncatedContent =
      textContent.length > maxLength
        ? textContent.slice(0, maxLength) + "\n\n[Content truncated due to length...]"
        : textContent;

    const model = getGenerativeModel({
      systemInstruction:
        "You are an expert at analyzing text documents. Provide helpful insights and answer questions about the document content.",
      maxOutputTokens: 1000,
      temperature: 0.7,
    });

    const result = await model.generateContent(
      `${userQuery || "Analyze this text document and summarize the key points."}\n\nDocument content:\n${truncatedContent}`,
    );
    return result.response.text() || "I couldn't analyze this text file properly.";
  } catch (error: any) {
    // Binary files (such as some PDFs) may fail a UTF-8 read. Fall back to a clear message.
    try {
      const binaryContent = await fs.readFile(filePath);
      return `I was unable to read this file as text. It appears to be a binary file (possibly PDF) with a size of ${binaryContent.length} bytes. To analyze PDF content properly, we would need a specialized PDF parser library.`;
    } catch {
      console.error("Text analysis error:", error);
      throw new Error(`Failed to analyze text: ${error.message}`);
    }
  }
}

async function analyzeDocumentFile(filePath: string, userQuery: string): Promise<string> {
  try {
    await fs.access(filePath);
    return await analyzeTextFile(filePath, userQuery || "Analyze this document and summarize the key points.");
  } catch (error: any) {
    console.error("Document analysis error:", error);
    throw new Error(`Failed to analyze document: ${error.message}`);
  }
}

async function analyzePdfFile(filePath: string, userQuery: string): Promise<string> {
  try {
    const pdfBuffer = await fs.readFile(filePath);
    const model = getGenerativeModel({
      systemInstruction:
        "You are an expert at analyzing documents. Provide helpful insights and answer questions about the document content.",
      maxOutputTokens: 1024,
      temperature: 0.7,
    });
    // Gemini can read PDFs directly, so we send the real file instead of guessing at its text.
    const result = await model.generateContent([
      { text: userQuery || "Summarize the key points of this document." },
      { inlineData: { mimeType: "application/pdf", data: pdfBuffer.toString("base64") } },
    ]);
    return result.response.text() || "I couldn't analyze this PDF properly.";
  } catch (error: any) {
    console.error("PDF analysis error:", error);
    throw new Error(`Failed to analyze PDF: ${error.message}`);
  }
}
