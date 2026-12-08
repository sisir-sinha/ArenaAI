
import Anthropic from '@anthropic-ai/sdk';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Project directory
const __dirname = path.dirname(
    fileURLToPath(import.meta.url)
);

// Load configuration
const config = JSON.parse(
    fs.readFileSync(
        path.join(__dirname, 'config.json'),
        'utf8'
    )
);

// API configuration
const apiKey = process.env.ARENA_API_KEY || config.apiKey;
const model = config.model || 'coding-router-preview';

// Official Anthropic SDK
const client = new Anthropic({
    baseURL: 'https://api.arena.ai',
    apiKey,
    timeout: 120000,
});

// JSON response helper
function json(res, status, data) {
    res.writeHead(status, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store'
    });

    res.end(JSON.stringify(data));
}

// HTTP server
http.createServer(async (req, res) => {

    const url = req.url;

    // Return public configuration
    if (req.method === 'GET' && url === '/config') {
        return json(res, 200, { model });
    }

    // Serve frontend files
    if (
        req.method === 'GET' &&
        ['/', '/index.html', '/app.js'].includes(url)
    ) {
        const file = url === '/app.js'
            ? 'app.js'
            : 'index.html';

        try {
            const body = fs.readFileSync(
                path.join(__dirname, file)
            );

            res.writeHead(200, {
                'Content-Type': file.endsWith('.js')
                    ? 'text/javascript'
                    : 'text/html; charset=utf-8'
            });

            return res.end(body);

        } catch {
            return json(res, 404, {
                error: 'File not found'
            });
        }
    }

    // Chat endpoint
    if (req.method !== 'POST' || url !== '/chat') {
        return json(res, 404, {
            error: 'Not found'
        });
    }

    // Validate API key
    if (!apiKey || apiKey === 'YOUR_ARENA_API_KEY') {
        return json(res, 400, {
            error: 'Configure your Arena API key and restart the server.'
        });
    }

    try {

        // Read request body
        let raw = '';

        for await (const chunk of req) {
            raw += chunk;

            if (raw.length > 1000000) {
                return json(res, 413, {
                    error: 'Request too large'
                });
            }
        }

        // Parse conversation history
        let messages;

        try {
            ({ messages } = JSON.parse(raw));
        } catch {
            return json(res, 400, {
                error: 'Invalid JSON'
            });
        }

        // Validate messages
        if (
            !Array.isArray(messages) ||
            !messages.length ||
            messages.some(m =>
                !m ||
                !['user', 'assistant'].includes(m.role) ||
                typeof m.content !== 'string'
            )
        ) {
            return json(res, 400, {
                error: 'Invalid messages'
            });
        }

        // Send request using official Anthropic SDK
        const message = await client.messages.create({
            model,
            max_tokens: 1024,
            messages,
        });

        // Extract text and skip thinking blocks
        const reply = message.content
            .filter(block => block.type === 'text')
            .map(block => block.text)
            .join('\n');

        if (!reply) {
            return json(res, 502, {
                error: 'No text response from Arena'
            });
        }

        // Return AI response
        return json(res, 200, { reply });

    } catch (error) {

        const status =
            Number.isInteger(error.status) &&
            error.status >= 400 &&
            error.status <= 599
                ? error.status
                : 502;

        return json(res, status, {
            error: error.message || 'Arena request failed'
        });
    }

}).listen(8000, '127.0.0.1', () => {
    console.log('Arena AI Chatbot is running');
    console.log('Open http://localhost:8000');
});
