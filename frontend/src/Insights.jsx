import { useEffect, useState } from "react";

export default function Insights({ token, orders }) {
  const [insights, setInsights] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();

    async function loadInsights() {
      setLoading(true);
      setError("");

      try {
        const response = await fetch(
          "http://127.0.0.1:8000/analytics/insights",
          {
            headers: {
              Authorization: `Bearer ${token}`,
            },
            signal: controller.signal,
          }
        );

        if (!response.ok) {
          throw new Error("Unable to load insights.");
        }

        const data = await response.json();
        setInsights(data.insights);
      } catch (error) {
        if (!controller.signal.aborted) {
          setError(error.message);
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    }

    loadInsights();

    return () => controller.abort();
  }, [token, orders]);

  return (
    <section className="flow-insights">
      <h2>✦ Flow Insights</h2>
      <p>Automated business analysis — All time</p>

      {loading ? (
        <p>Analysing your business...</p>
      ) : error ? (
        <p role="alert">{error}</p>
      ) : (
        insights.map((insight) => (
          <div
            key={insight.title}
            className={`insight-card ${insight.type}`}
          >
            <h3>{insight.title}</h3>
            <p>{insight.message}</p>
          </div>
        ))
      )}
    </section>
  );
}