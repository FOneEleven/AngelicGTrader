import React, { useState } from "react";

import {
  Menu,
  X,
  BarChart3,
  Radar,
  Brain,
  Layers,
  Activity,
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
    icon: Layers,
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

export default function WorkspaceNav({
  activeTab,
  setActiveTab,
}) {
  const [menuOpen, setMenuOpen] =
    useState(false);

  return (
    <>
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

        <button
          className="mobile-menu-btn"
          onClick={() =>
            setMenuOpen(!menuOpen)
          }
        >
          {menuOpen ? (
            <X size={22} />
          ) : (
            <Menu size={22} />
          )}
        </button>
      </div>

      {menuOpen && (
        <>
          <div
            className="mobile-overlay"
            onClick={() =>
              setMenuOpen(false)
            }
          />

          <div className="mobile-drawer">
            <div className="mobile-drawer-header">
              <strong>
                WORKSPACE
              </strong>
            </div>

            {tabs.map((tab) => {
              const Icon = tab.icon;

              return (
                <button
                  key={tab.id}
                  className={`mobile-nav-item ${
                    activeTab === tab.id
                      ? "active"
                      : ""
                  }`}
                  onClick={() => {
                    setActiveTab(
                      tab.id
                    );
                    setMenuOpen(false);
                  }}
                >
                  <Icon size={18} />

                  {tab.label}
                </button>
              );
            })}
          </div>
        </>
      )}
    </>
  );
}