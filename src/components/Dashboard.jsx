import React from "react";

import {
  LayoutDashboard,
  Radar,
  Brain,
  Shield,
  Activity,
  History,
  ScrollText,
} from "lucide-react";

const pages = [
  {
    title: "Dashboard",
    description:
      "Overview of your sports-market operation.",
    icon: LayoutDashboard,
  },
  {
    title: "Live Market Scanner",
    description:
      "Monitor live Kalshi opportunities.",
    icon: Radar,
  },
  {
    title: "AI Predictions",
    description:
      "Generate and review model predictions.",
    icon: Brain,
  },
  {
    title: "Season Manager",
    description:
      "Manage season pieces and progression.",
    icon: Shield,
  },
  {
    title: "Game Day",
    description:
      "Active matchup execution center.",
    icon: Activity,
  },
  {
    title: "Prediction History",
    description:
      "Historical results and performance.",
    icon: History,
  },
  {
    title: "System Logs",
    description:
      "Diagnostics and activity tracking.",
    icon: ScrollText,
  },
];

export default function Dashboard() {
  return (
    <div className="workspace-page">
      <div className="workspace-header">
        <div className="workspace-label">
          WORKSPACE
        </div>

        <h1>Command Center</h1>

        <p>
          Select a workspace module to begin.
        </p>
      </div>

      <div className="workspace-grid">
        {pages.map((page) => {
          const Icon = page.icon;

          return (
            <button
              key={page.title}
              className="workspace-card"
            >
              <Icon size={28} />

              <h2>{page.title}</h2>

              <p>
                {page.description}
              </p>
            </button>
          );
        })}
      </div>
    </div>
  );
}