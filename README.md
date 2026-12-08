# Arena Claude Chat
Requires Node.js 20+ and internet access for Arena and the Tailwind / Font Awesome CDNs. No npm install needed.
1. Extract ZIP. Edit config.json and replace YOUR_ARENA_API_KEY.
2. For Claude-only access, replace coding-router-preview with the exact Claude model ID available to your Arena account. The default router does not guarantee Claude.
3. Run `node server.js` in this folder.
4. Open http://localhost:8000.
To list models in Git Bash: `curl https://api.arena.ai/v1/models -H "Authorization: Bearer YOUR_API_KEY"`
The local server keeps the key out of browser JavaScript and only listens on loopback. Do not share config.json with a real key. Public deployment requires authentication, rate limits and production asset builds. Chat history is in memory and resets on refresh. Stop cancels browser waiting, not necessarily upstream processing. API access and model availability depend on your Arena account.
