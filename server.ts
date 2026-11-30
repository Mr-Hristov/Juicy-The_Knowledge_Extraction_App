import express from "express";
import multer from "multer";
import { createServer as createViteServer } from "vite";
import path from "path";
import dotenv from "dotenv";
import { setGlobalDispatcher, Agent } from "undici";

// Prevent Node.js fetch from timing out on massive million-token prompts.
// The default HTTP headers timeout is 300 seconds (5 minutes). 
// Massive context windows can take longer to compute TTFT (time-to-first-token).
setGlobalDispatcher(new Agent({
  headersTimeout: 900_000, // 15 minutes
  connectTimeout: 60_000, // 1 minute
  bodyTimeout: 0, // No timeout on massive streaming downloads
}));

dotenv.config();

import { extractKnowledge } from "./src/lib/extractor";

async function startServer() {
  const app = express();
  const PORT = 3000;

  // Configure multer for file uploads (in memory)
  const upload = multer({ storage: multer.memoryStorage() });

  app.use(express.json());

  // API Route for extraction
  app.post("/api/extract", upload.single("file"), async (req, res) => {
    console.log("Received request to /api/extract");
    try {
      if (!req.file) {
        return res.status(400).json({ error: "No file uploaded" });
      }

      const file = req.file;
      const ext = path.extname(file.originalname).toLowerCase();
      let text = "";

      if (ext === ".txt" || ext === ".md") {
        text = file.buffer.toString("utf-8");
      } else {
        return res
          .status(400)
          .json({
            error: "Unsupported file type. Please upload .txt or .md",
          });
      }

      if (!text.trim()) {
        return res
          .status(400)
          .json({ error: "File is empty or text could not be extracted." });
      }

      const authHeader = req.headers.authorization;
      const apiKey = authHeader && authHeader.startsWith('Bearer ') ? authHeader.substring(7) : null;

      if (!apiKey) {
        return res.status(401).json({ error: "Missing Gemini API Key in Authorization header." });
      }

      // Set headers for Server-Sent Events (SSE) / Chunked response
      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Transfer-Encoding", "chunked");
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no"); // Prevent NGINX/Platform buffering
      
      res.flushHeaders(); // Explicitly push headers out immediately

      // Helper to send updates to the client
      const sendUpdate = (
        type: string,
        payload?: any,
      ) => {
        res.write(JSON.stringify({ type, payload }) + "\n");
        // Use res.flush() if compression was added, but X-Accel-Buffering handles the proxy layer
      };

      // Keep-alive heartbeat: send a ping every 10 seconds to prevent the proxy from
      // severing the connection during massive Time-To-First-Token (TTFT) waits.
      const heartbeat = setInterval(() => {
        sendUpdate("ping");
      }, 10000);

      sendUpdate("log", "> File received. Initializing extraction engine...");

      // Run the extraction FSM
      try {
        const finalMarkdown = await extractKnowledge(apiKey, text, sendUpdate);
        clearInterval(heartbeat);
        sendUpdate("result", finalMarkdown);
      } catch (err: any) {
        clearInterval(heartbeat);
        console.error("Extraction error:", err);
        let errorMessage = err.message || "An error occurred during extraction.";
        if (errorMessage.includes("API key not valid") || errorMessage.includes("API_KEY_INVALID")) {
          errorMessage = "Invalid Gemini API Key. If you deployed this app to Cloud Run, please ensure you have set the GEMINI_API_KEY environment variable correctly in the Cloud Run console.";
        }
        sendUpdate("error", errorMessage);
      }

      res.end();
    } catch (error: any) {
      console.error("Server error:", error);
      if (!res.headersSent) {
        res
          .status(500)
          .json({ error: error.message || "Internal server error" });
      } else {
        res.end();
      }
    }
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
