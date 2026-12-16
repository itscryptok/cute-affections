// API base for the static frontend. The API is a separate service; this page
// must render instantly even while that service is asleep (free-tier wake).
// Override per-load for local testing with ?api=http://localhost:3000
window.CA_API_BASE = "https://cute-affections-api.onrender.com";
