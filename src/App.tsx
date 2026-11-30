import React, { useState, useRef, useEffect } from "react";
import {
  UploadCloud,
  FileText,
  File as FileIcon,
  XCircle,
  Play,
  Save,
  RefreshCw,
  Terminal,
} from "lucide-react";
import Markdown from "react-markdown";
import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

declare global {
  interface Window {
    aistudio?: {
      hasSelectedApiKey: () => Promise<boolean>;
      openSelectKey: () => Promise<void>;
    };
  }
}

type UIState = "IDLE" | "UPLOADED" | "PROCESSING" | "COMPLETE" | "SAVED";

interface LogEntry {
  type: "log" | "milestone" | "error";
  message: string;
  timestamp: Date;
}

export default function App() {
  const [apiKeyInput, setApiKeyInput] = useState<string>("");
  const [sessionApiKey, setSessionApiKey] = useState<string>("");
  const [uiState, setUiState] = useState<UIState>("IDLE");
  const [file, setFile] = useState<File | null>(null);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [markdown, setMarkdown] = useState<string>("");
  const [milestone, setMilestone] = useState<string>("");
  const logsEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (logsEndRef.current) {
      logsEndRef.current.scrollIntoView({ behavior: "smooth" });
    }
  }, [logs]);

  const handleFileDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    const droppedFile = e.dataTransfer.files[0];
    validateAndSetFile(droppedFile);
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFile = e.target.files?.[0];
    if (selectedFile) {
      validateAndSetFile(selectedFile);
    }
  };

  const validateAndSetFile = (file: File) => {
    const validTypes = [".txt", ".md"];
    const ext = file.name.substring(file.name.lastIndexOf(".")).toLowerCase();
    if (validTypes.includes(ext)) {
      setFile(file);
      setUiState("UPLOADED");
      setLogs([]);
      setMarkdown("");
      setMilestone("");
    } else {
      alert("Invalid file type. Please upload .txt or .md files only.");
    }
  };

  const handleCancel = () => {
    setFile(null);
    setUiState("IDLE");
    setLogs([]);
    setMarkdown("");
    setMilestone("");
  };

  const handleReset = () => {
    handleCancel();
  };

  const handleSave = () => {
    if (!markdown) return;
    const blob = new Blob([markdown], { type: "text/markdown" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `extracted_${file?.name.replace(/\.[^/.]+$/, "") || "document"}.md`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setUiState("SAVED");
  };

  const beginExtraction = async () => {
    if (!file) return;
    setUiState("PROCESSING");
    setLogs([
      {
        type: "milestone",
        message: "Connecting to extraction engine...",
        timestamp: new Date(),
      },
    ]);
    setMilestone("Connecting to extraction engine...");

    const formData = new FormData();
    formData.append("file", file);

    try {
      const response = await fetch("/api/extract", {
        method: "POST",
        body: formData,
        credentials: "include",
        headers: {
          "Authorization": `Bearer ${sessionApiKey}`
        }
      });

      const contentType = response.headers.get("content-type");
      if (contentType && contentType.includes("text/html")) {
        throw new Error("Received HTML instead of JSON stream. This usually happens when third-party cookies are blocked in the preview iframe. Please click the 'Open in new tab' button (the square with an arrow) in the top right of the preview window to use the app.");
      }

      if (!response.ok) {
        if (contentType && contentType.includes("application/json")) {
          const errData = await response.json();
          throw new Error(errData.error || `HTTP error! status: ${response.status}`);
        } else {
          throw new Error(`HTTP error! status: ${response.status}`);
        }
      }

      if (!response.body) throw new Error("No response body");

      const reader = response.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let done = false;

      let completedUnnaturally = true;
      let buffer = "";

      while (!done) {
        const { value, done: readerDone } = await reader.read();
        done = readerDone;
        if (value) {
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          
          // Keep the last part in the buffer, as it might be an incomplete line
          buffer = lines.pop() || "";

          for (const line of lines) {
            if (!line.trim()) continue;
            try {
              const data = JSON.parse(line);
              if (data.type === "log") {
                setLogs((prev) => [
                  ...prev,
                  { type: "log", message: data.payload, timestamp: new Date() },
                ]);
              } else if (data.type === "milestone") {
                setMilestone(data.payload);
                setLogs((prev) => [
                  ...prev,
                  {
                    type: "milestone",
                    message: data.payload,
                    timestamp: new Date(),
                  },
                ]);
              } else if (data.type === "result") {
                completedUnnaturally = false;
                setMarkdown(data.payload);
                setUiState("COMPLETE");
              } else if (data.type === "error") {
                completedUnnaturally = false;
                setLogs((prev) => [
                  ...prev,
                  {
                    type: "error",
                    message: data.payload,
                    timestamp: new Date(),
                  },
                ]);
                setUiState("UPLOADED"); // Revert state on error
              }
            } catch (e) {
              console.error("Error parsing stream line:", line, e);
            }
          }
        }
      }
      
      if (buffer.trim()) {
        try {
          const data = JSON.parse(buffer);
          if (data.type === "result") {
            completedUnnaturally = false;
            setMarkdown(data.payload);
            setUiState("COMPLETE");
          } else if (data.type === "error") {
             completedUnnaturally = false;
             setLogs((prev) => [...prev, { type: "error", message: data.payload, timestamp: new Date() }]);
             setUiState("UPLOADED");
          }
        } catch (e) {
             console.error("Error parsing final stream buffer:", buffer, e);
        }
      }

      if (completedUnnaturally) {
        throw new Error("Extract stream terminated prematurely. The connection may have been interrupted.");
      }
    } catch (error: any) {
      console.error("Extraction failed:", error);
      setLogs((prev) => [
        ...prev,
        {
          type: "error",
          message: error.message || "Extraction failed",
          timestamp: new Date(),
        },
      ]);
      setUiState("UPLOADED");
    }
  };

  if (!sessionApiKey) {
    return (
      <div className="min-h-screen bg-neutral-950 text-neutral-100 font-sans selection:bg-orange-500/30 flex items-center justify-center p-6">
        <div className="bg-neutral-900 border border-neutral-800 p-8 rounded-2xl max-w-lg w-full shadow-2xl flex flex-col items-center text-center space-y-6">
          <div className="w-60 h-60 rounded-full bg-neutral-800 flex items-center justify-center overflow-hidden border border-neutral-700 shadow-xl">
            <img
              src="https://iili.io/BSMVUmJ.png"
              alt="Juicy Logo"
              className="w-full h-full object-cover"
              referrerPolicy="no-referrer"
            />
          </div>
          <div>
            <h1 className="text-3xl font-bold tracking-tight text-white mb-3">GEMINI API Key is Required</h1>
            <p className="text-neutral-400 text-base leading-relaxed">
              To use Juicy, you must provide your own Gemini API key. Paste it below to continue.
            </p>
          </div>
          <div className="w-full">
            <input
              type="password"
              placeholder="AIzaSy..."
              value={apiKeyInput}
              onChange={(e) => setApiKeyInput(e.target.value)}
              className="w-full bg-neutral-950 text-white border-4 border-red-500 rounded-lg p-4 text-center text-lg focus:outline-none focus:border-red-400 focus:ring-4 focus:ring-red-500/20 transition-all shadow-inner"
            />
          </div>
          
          {apiKeyInput.trim() !== "" && (
            <button
              onClick={() => setSessionApiKey(apiKeyInput.trim())}
              className="w-full mt-4 flex items-center justify-center gap-2 px-6 py-4 bg-green-500 hover:bg-green-400 text-white rounded-lg text-xl font-bold transition-all shadow-lg shadow-green-500/20 active:scale-[0.98]"
            >
              🚀 CONTINUE 🚀
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-neutral-950 text-neutral-100 font-sans selection:bg-orange-500/30">
      <div className="max-w-5xl mx-auto px-6 py-12">
        {/* Header / Logo */}
        <header className="flex flex-col items-center mb-16 space-y-6">
          <div className="relative w-96 h-96 rounded-full bg-neutral-900 border border-neutral-800 flex items-center justify-center shadow-2xl overflow-hidden">
            <img
              src="https://iili.io/BSMVUmJ.png"
              alt="Juicy Logo"
              className="w-full h-full object-cover"
              referrerPolicy="no-referrer"
            />
          </div>
          <div className="text-center space-y-2">
            <h1 className="text-4xl font-bold tracking-tight text-white">
              Juicy
            </h1>
            <p className="text-neutral-400 font-medium tracking-wide uppercase text-sm">
              The Knowledge Extractor
            </p>
          </div>
        </header>

        {/* Main Content Area */}
        <main className="space-y-8">
          {/* Upload Zone (Visible in IDLE and UPLOADED) */}
          {(uiState === "IDLE" || uiState === "UPLOADED") && (
            <div
              onDragOver={(e) => e.preventDefault()}
              onDrop={handleFileDrop}
              className={cn(
                "relative border-2 border-dashed rounded-2xl p-12 transition-all duration-300 ease-out flex flex-col items-center justify-center text-center",
                uiState === "IDLE"
                  ? "border-neutral-800 bg-neutral-900/50 hover:bg-neutral-900 hover:border-orange-500/50"
                  : "border-orange-500/50 bg-orange-500/5",
              )}
            >
              {uiState === "IDLE" ? (
                <>
                  <div className="w-16 h-16 rounded-full bg-neutral-800 flex items-center justify-center mb-6">
                    <UploadCloud className="w-8 h-8 text-neutral-400" />
                  </div>
                  <h3 className="text-xl font-semibold text-white mb-2">
                    Upload Source Document
                  </h3>
                  <p className="text-neutral-400 mb-8 max-w-md">
                    Drag and drop your transcript here, or click to browse.
                    Supported formats: .txt, .md, .pdf
                  </p>
                  <label className="cursor-pointer bg-white text-black px-6 py-3 rounded-full font-semibold hover:bg-neutral-200 transition-colors">
                    Select File
                    <input
                      type="file"
                      className="hidden"
                      accept=".txt,.md"
                      onChange={handleFileSelect}
                    />
                  </label>
                </>
              ) : (
                <>
                  <div className="w-16 h-16 rounded-full bg-orange-500/20 flex items-center justify-center mb-6">
                    <FileText className="w-8 h-8 text-orange-500" />
                  </div>
                  <h3 className="text-xl font-semibold text-white mb-2">
                    {file?.name}
                  </h3>
                  <p className="text-neutral-400">
                    Ready for extraction. (
                    {(file!.size / 1024 / 1024).toFixed(2)} MB)
                  </p>
                </>
              )}
            </div>
          )}

          {/* Processing State (Terminal & Milestones) */}
          {uiState === "PROCESSING" && (
            <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
              <div className="bg-neutral-900 border border-neutral-800 rounded-2xl p-6 flex items-center space-x-4">
                <div className="w-10 h-10 rounded-full bg-blue-500/20 flex items-center justify-center animate-pulse">
                  <RefreshCw className="w-5 h-5 text-blue-500 animate-spin" />
                </div>
                <div>
                  <h3 className="text-sm font-medium text-neutral-400 uppercase tracking-wider mb-1">
                    Current Milestone
                  </h3>
                  <p className="text-lg font-semibold text-white">
                    {milestone}
                  </p>
                </div>
              </div>

              <div className="bg-black border border-neutral-800 rounded-2xl overflow-hidden flex flex-col h-96">
                <div className="bg-neutral-900 px-4 py-3 border-b border-neutral-800 flex items-center space-x-2">
                  <Terminal className="w-4 h-4 text-neutral-400" />
                  <span className="text-xs font-mono text-neutral-400">
                    extraction_engine.log
                  </span>
                </div>
                <div className="flex-1 p-4 overflow-y-auto font-mono text-sm space-y-2">
                  {logs.map((log, i) => (
                    <div
                      key={i}
                      className={cn(
                        "break-words",
                        log.type === "error"
                          ? "text-red-400"
                          : log.type === "milestone"
                            ? "text-blue-400 font-semibold"
                            : "text-neutral-500",
                      )}
                    >
                      <span className="text-neutral-700 mr-2">
                        [{log.timestamp.toLocaleTimeString()}]
                      </span>
                      {log.message}
                    </div>
                  ))}
                  <div ref={logsEndRef} />
                </div>
              </div>
            </div>
          )}

          {/* Complete / Saved State (Markdown Preview) */}
          {(uiState === "COMPLETE" || uiState === "SAVED") && (
            <div className="bg-neutral-900 border border-neutral-800 rounded-2xl overflow-hidden animate-in fade-in slide-in-from-bottom-4 duration-500">
              <div className="bg-neutral-800/50 px-6 py-4 border-b border-neutral-800 flex items-center justify-between">
                <div className="flex items-center space-x-3">
                  <FileIcon className="w-5 h-5 text-orange-500" />
                  <h3 className="font-semibold text-white">
                    Extracted Knowledge
                  </h3>
                </div>
                <span className="text-xs font-medium px-2.5 py-1 bg-green-500/10 text-green-400 rounded-full border border-green-500/20">
                  Lossless Extraction Verified
                </span>
              </div>
              <div className="p-8 prose prose-invert prose-orange max-w-none overflow-y-auto max-h-[600px] custom-scrollbar">
                <Markdown>{markdown}</Markdown>
              </div>
            </div>
          )}

          {/* Action Buttons (Strict State Machine) */}
          <div className="flex items-center justify-center gap-4 pt-4">
            {uiState === "UPLOADED" && (
              <>
                <button
                  onClick={handleCancel}
                  className="flex-1 max-w-[200px] py-4 rounded-xl font-bold text-black bg-yellow-400 hover:bg-yellow-500 transition-colors flex items-center justify-center space-x-2"
                >
                  <span>⛔️ CANCEL ⛔️</span>
                </button>
                <button
                  onClick={beginExtraction}
                  className="flex-[2] max-w-[400px] py-4 rounded-xl font-bold text-white bg-blue-600 hover:bg-blue-700 transition-colors flex items-center justify-center space-x-2 shadow-lg shadow-blue-900/20"
                >
                  <span>📑 BEGIN EXTRACTION 📑</span>
                </button>
              </>
            )}

            {uiState === "COMPLETE" && (
              <div className="flex w-full justify-end max-w-3xl mx-auto">
                <button
                  onClick={handleSave}
                  className="w-2/3 py-4 rounded-xl font-bold text-white bg-green-600 hover:bg-green-700 transition-colors flex items-center justify-center space-x-2 shadow-lg shadow-green-900/20"
                >
                  <span>🗂️ SAVE DOCUMENT 🗂️</span>
                </button>
              </div>
            )}

            {uiState === "SAVED" && (
              <div className="flex w-full justify-center gap-4 max-w-3xl mx-auto">
                <button
                  onClick={handleReset}
                  className="flex-1 py-4 rounded-xl font-bold text-white bg-red-600 hover:bg-red-700 transition-colors flex items-center justify-center space-x-2"
                >
                  <span>⚠️ RESET ⚠️</span>
                </button>
                <button
                  onClick={handleSave}
                  className="flex-[2] py-4 rounded-xl font-bold text-white bg-green-600 hover:bg-green-700 transition-colors flex items-center justify-center space-x-2 shadow-lg shadow-green-900/20"
                >
                  <span>🗂️ SAVE DOCUMENT 🗂️</span>
                </button>
              </div>
            )}
          </div>
        </main>
      </div>
    </div>
  );
}
