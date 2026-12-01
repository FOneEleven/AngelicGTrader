import React, { useState } from "react";

import {
  Activity,
  BarChart3,
  Radar,
  Brain,
  Layers,
  History,
  ScrollText,
  Menu,
  ChevronLeft,
} from "lucide-react";

const tabs = [
  { id: "dashboard", label: "Dashboard", icon: BarChart3 },
  { id: "scanner", label: "Live Market Scanner", icon: Radar },
  { id: "predictions", label: "AI Predictions", icon: Brain },
  { id: "season", label: "Season Manager", icon: Layers },
  { id: "gameday", label: "Game Day", icon: Activity },
  { id: "history", label: "Prediction History", icon: History },
  { id: "logs", label: "System Logs", icon: ScrollText },
];

export default function App() {
  const [activeTab, setActiveTab] =
    useState("dashboard");

  const [sidebarOpen, setSidebarOpen] =
    useState(true);

  return (
    <div className="app-shell">

      <aside
        className={`sidebar ${
          sidebarOpen
            ? ""
            : "collapsed"
        }`}
      >
        <div className="brand-section">

          <div className="brand-row">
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

          <button
            className="menu-toggle"
            onClick={() =>
              setSidebarOpen(false)
            }
          >
            <ChevronLeft size={20} />
          </button>
        </div>

        <nav className="sidebar-nav">
          {tabs.map((tab) => {
            const Icon = tab.icon;

            return (
              <button
                key={tab.id}
                className={`sidebar-tab ${
                  activeTab === tab.id
                    ? "active"
                    : ""
                }`}
                onClick={() =>
                  setActiveTab(tab.id)
                }
              >
                <Icon size={18} />
                <span>
                  {tab.label}
                </span>
              </button>
            );
          })}
        </nav>
      </aside>

      {!sidebarOpen && (
        <button
          className="sidebar-reopen"
          onClick={() =>
            setSidebarOpen(true)
          }
        >
          <Menu size={22} />
        </button>
      )}

      <main className="content-area">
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
            Page content coming soon.
          </p>
        </div>
      </main>
    </div>
  );
}