import React, { useState } from "react";

import {
  Activity,
  BarChart3,
  Radar,
  Brain,
  Sword,
  History,
  ScrollText,
} from "lucide-react";

const tabs = [
  {
    id: "dashboard",
    label: "Dashboard",
    icon: BarChart3,
  },
  {
    id: "scanner",
    label: "Live Market Scanner",
    icon: Radar,
  },
  {
    id: "predictions",
    label: "AI Predictions",
    icon: Brain,
  },
  {
    id: "season",
    label: "Season Manager",
    icon: Sword,
  },
  {
    id: "gameday",
    label: "Game Day",
    icon: Activity,
  },
  {
    id: "history",
    label: "Prediction History",
    icon: History,
  },
  {
    id: "logs",
    label: "System Logs",
    icon: ScrollText,
  },
];

export default function App() {
  const [activeTab, setActiveTab] =
    useState("dashboard");

  return (
    <div className="app-shell">
      <header className="agt-header">
        <div className="agt-brand">
          <div className="pulse-logo">
            <Activity size={24} />
          </div>

          <div>
            <div className="brand-title">
              AngelicGTrader
            </div>

            <div className="brand-subtitle">
              THE RL SPORTS BOOK
            </div>
          </div>
        </div>

        <div className="workspace-nav">
          <div className="workspace-label">
            WORKSPACE
          </div>

          <div className="workspace-tabs">
            {tabs.map((tab) => {
              const Icon = tab.icon;

              return (
                <button
                  key={tab.id}
                  className={`workspace-tab ${
                    activeTab === tab.id
                      ? "active"
                      : ""
                  }`}
                  onClick={() =>
                    setActiveTab(tab.id)
                  }
                >
                  <Icon size={14} />

                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>
      </header>

      <main className="workspace-content">
        <div className="page-placeholder">
          <h1>
            {
              tabs.find(
                (t) =>
                  t.id === activeTab
              )?.label
            }
          </h1>

          <p>
            Page content coming next.
          </p>
        </div>
      </main>
    </div>
  );
}