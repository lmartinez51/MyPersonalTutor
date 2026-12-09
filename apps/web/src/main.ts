import "./style.css";

type HealthResponse = {
  status: string;
  service: string;
  version: string;
};

const statusElement = document.querySelector<HTMLParagraphElement>("#apiStatus");
const detailsElement = document.querySelector<HTMLElement>("#apiDetails");
const statusDot = document.querySelector<HTMLSpanElement>("#statusDot");

async function checkApi(): Promise<void> {
  if (!statusElement || !detailsElement || !statusDot) return;

  try {
    const response = await fetch("/api/health", { headers: { Accept: "application/json" } });
    if (!response.ok) throw new Error(`API returned HTTP ${response.status}`);

    const health = (await response.json()) as HealthResponse;
    if (health.status !== "ok") throw new Error("API health response was not OK");

    statusElement.textContent = "Connected. The local backend is responding.";
    detailsElement.textContent = `${health.service} · v${health.version}`;
    statusDot.classList.add("online");
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown connection error";
    statusElement.textContent = "The API is not reachable. Start the backend and refresh this page.";
    detailsElement.textContent = message;
    statusDot.classList.remove("online");
  }
}

void checkApi();
