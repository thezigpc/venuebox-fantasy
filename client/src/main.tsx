import React from "react";
import ReactDOM from "react-dom/client";
import { basePath, ErrorBoundary, OnScreenKeyboard } from "@bargames/gamekit/client";
import { AdminPage } from "./pages/AdminPage";
import { PhonePage } from "./pages/PhonePage";
import { TvPage } from "./pages/TvPage";
import "./index.css";

// Three pages (bargames.json routes): player "/" patrons on their phones, table "/tv" the
// big-screen leaderboard, admin "/admin" the staff page.
const prefix = basePath();
const here = prefix && location.pathname.startsWith(prefix) ? location.pathname.slice(prefix.length) : location.pathname;
const path = here.replace(/\/+$/, "") || "/";
const Page = path === "/admin" ? AdminPage : path === "/tv" ? TvPage : PhonePage;

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ErrorBoundary
      fallback={(_error, reload) => (
        <div className="center-page">
          <h1>Something broke</h1>
          <p className="muted">Reloading usually fixes it.</p>
          <button className="primary" onClick={reload}>
            Reload
          </button>
        </div>
      )}
    >
      <Page />
    </ErrorBoundary>
    {path !== "/tv" && <OnScreenKeyboard />}
  </React.StrictMode>,
);
