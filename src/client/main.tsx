import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";

import { App } from "./App";
import { IdentityProvider } from "./IdentityProvider";
import { initializeBrowserTelemetry } from "./browser-telemetry";
import "./styles.css";

function Root() {
  return (
    <StrictMode>
      <BrowserRouter>
        <IdentityProvider>
          <App />
        </IdentityProvider>
      </BrowserRouter>
    </StrictMode>
  );
}

const root = document.getElementById("root");
if (!root) {
  throw new Error("The application root is missing.");
}

initializeBrowserTelemetry();
createRoot(root).render(<Root />);
