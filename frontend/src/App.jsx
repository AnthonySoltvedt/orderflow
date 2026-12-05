import { useEffect, useState } from "react";
import Insights from "./Insights";
import Login from "./Login";
import "./App.css";

const API_URL = "http://127.0.0.1:8000";

function amountInCents(amount) {
  const [whole, fraction = ""] = amount.split(".");
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
}

function formatOrderValue(cents, currency) {
  const formatter = new Intl.NumberFormat("en-GB", {
    style: "currency",
    currency,
    currencyDisplay: "code",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

  return formatter.formatToParts(cents / 100n).map((part) =>
    part.type === "fraction"
      ? String(cents % 100n).padStart(2, "0")
      : part.value
  ).join("");
}

function getOrderValues(orders) {
  const valuesByCurrency = new Map();

  for (const { total_amount: amount, currency } of orders) {
    if (amount == null || !currency) continue;

    const values = valuesByCurrency.get(currency) ?? { total: 0n, count: 0n };
    values.total += amountInCents(amount);
    values.count += 1n;
    valuesByCurrency.set(currency, values);
  }

  return [...valuesByCurrency].sort(([a], [b]) => a.localeCompare(b)).map(
    ([currency, { total, count }]) => ({
      currency,
      total: formatOrderValue(total, currency),
      average: formatOrderValue((total + count / 2n) / count, currency),
    })
  );
}

function orderDay(timestamp) {
  if (!timestamp) return null;
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
}

function filterAnalyticsOrders(orders, range, now = new Date()) {
  if (range === "all") return orders;

  const firstDay = new Date(now);
  firstDay.setUTCDate(firstDay.getUTCDate() - (Number(range) - 1));
  const start = orderDay(firstDay);
  const end = orderDay(now);

  return orders.filter(({ created_at }) => {
    const day = orderDay(created_at);
    return day !== null && day >= start && day <= end;
  });
}

function getDailyValues(orders, currency) {
  const totals = new Map();

  for (const order of orders) {
    if (order.currency !== currency || order.total_amount == null) continue;
    const day = orderDay(order.created_at);
    if (day === null) continue;

    totals.set(day, (totals.get(day) ?? 0n) + amountInCents(order.total_amount));
  }

  return [...totals].sort(([a], [b]) => a.localeCompare(b));
}

function Analytics({ orders, loading }) {
  const [range, setRange] = useState("30");
  const [selectedCurrency, setSelectedCurrency] = useState("");
  const periodOrders = filterAnalyticsOrders(orders, range);
  const orderValues = getOrderValues(periodOrders);
  const currency = orderValues.find((value) => value.currency === selectedCurrency)
    ?.currency ?? orderValues[0]?.currency;
  const dailyValues = getDailyValues(periodOrders, currency);
  const maxDailyValue = dailyValues.reduce(
    (max, [, value]) => value > max ? value : max,
    0n
  );

  return (
    <section className="flow-analytics">
      <div className="flow-welcome">
        <h1>Analytics</h1>
      </div>

      <div className="order-filters">
        <label>
          Date range
          <select value={range} onChange={(event) => setRange(event.target.value)}>
            <option value="7">Last 7 days</option>
            <option value="30">Last 30 days</option>
            <option value="all">All time</option>
          </select>
        </label>
      </div>

      {loading ? (
        <p>Loading orders…</p>
      ) : (
        <>
          <div className="summary-container" aria-label="Period summary">
            <div className="summary-card">
              <h3>Total Orders</h3>
              <p>{periodOrders.length}</p>
            </div>
            <div className="summary-card">
              <h3>Total Order Value</h3>
              {orderValues.length === 0
                ? <p>—</p>
                : orderValues.map(({ currency, total }) => <p key={currency}>{total}</p>)}
            </div>
            <div className="summary-card">
              <h3>Average Order Value</h3>
              {orderValues.length === 0
                ? <p>—</p>
                : orderValues.map(({ currency, average }) => <p key={currency}>{average}</p>)}
            </div>
          </div>

          <div className="summary-card analytics-chart">
            <div className="analytics-chart-heading">
              <h2>Daily order value (UTC)</h2>
              {currency && (
                <label>
                  Currency
                  <select value={currency} onChange={(event) => setSelectedCurrency(event.target.value)}>
                    {orderValues.map(({ currency }) => (
                      <option key={currency} value={currency}>{currency}</option>
                    ))}
                  </select>
                </label>
              )}
            </div>
            {dailyValues.length === 0 ? (
              <div>No dated, priced orders for this selection.</div>
            ) : (
              <ul className="analytics-bars">
                {dailyValues.map(([day, value]) => (
                  <li key={day}>
                    <time dateTime={day}>{day}</time>
                    <div className="analytics-bar-track" aria-hidden="true">
                      <div
                        className="analytics-bar-fill"
                        style={{ width: maxDailyValue === 0n ? "0%" : `${Number(value * 10000n / maxDailyValue) / 100}%` }}
                      />
                    </div>
                    <span>{formatOrderValue(value, currency)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </section>
  );
}

const CSV_SAMPLE = [
  "order_number,customer,total_amount,currency,created_at",
  "91006,CSV Preview Test,25.00,GBP,2026-11-27T10:00:00Z",
  "91003,Duplicate Test,49.95,GBP,2026-11-27T10:00:00Z",
  "91007,Invalid Amount Test,abc,GBP,2026-11-27T10:00:00Z",
].join("\n");

function OrderCsvPreview({ token, onSessionExpired, onImported }) {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [resultMessage, setResultMessage] = useState("");
  const readyRows = rows?.filter((row) => row.status === "Ready") ?? [];

  async function sendCsv(path, body) {
    const response = await fetch(`${API_URL}/orders/csv/${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "text/csv",
      },
      body,
    });

    if (response.status === 401) {
      onSessionExpired();
      return null;
    }
    const result = await response.json();
    if (!response.ok) {
      throw new Error(result.detail || "Unable to process the CSV.");
    }
    return result;
  }

  async function importReadyOrders() {
    setError("");
    setResultMessage("");
    setImporting(true);

    // Send only the reviewed Ready rows and quote all fields for CSV round-tripping.
    const columns = ["order_number", "customer", "total_amount", "currency", "created_at"];
    const csv = [
      columns.join(","),
      ...readyRows.map((row) =>
        columns.map((column) => '"' + String(row[column]).replaceAll('"', '""') + '"').join(",")
      ),
    ].join("\n");

    try {
      const result = await sendCsv("import", csv);
      if (!result) return;

      const outcomes = new Map(result.rows.map((row, index) => [
        readyRows[index].line,
        row,
      ]));
      setRows((previous) => previous.map((row) => {
        const outcome = outcomes.get(row.line);
        return outcome ? { ...row, status: outcome.status, reason: outcome.reason } : row;
      }));
      onImported(result.imported_orders);
      const count = result.imported_orders.length;
      setResultMessage(`Imported ${count} ${count === 1 ? "order" : "orders"}.`);
    } catch (error) {
      setError(error.message);
    } finally {
      setImporting(false);
    }
  }

  async function previewCsv(event) {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file) return;
    setRows(null);
    setError("");
    setResultMessage("");
    if (file.size > 256 * 1024) {
      setError("Choose a CSV file of at most 256 KiB.");
      return;
    }

    setLoading(true);
    try {
      const result = await sendCsv("preview", file);
      if (result) setRows(result.rows);
    } catch (error) {
      setError(error.message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <section className="orders-section" aria-labelledby="csv-preview-title">
      <h2 id="csv-preview-title">CSV order preview</h2>
      <p>Check up to 1,000 orders before import. Previewing saves no orders.</p>
      <p>
        <a
          href={`data:text/csv;charset=utf-8,${encodeURIComponent(CSV_SAMPLE)}`}
          download="flow-csv-preview.csv"
        >
          Download a sample CSV
        </a>
      </p>
      <label>
        Choose CSV file{" "}
        <input type="file" accept=".csv,text/csv" onChange={previewCsv} disabled={loading || importing} />
      </label>

      {loading && <p role="status">Checking CSV…</p>}
      {error && <p role="alert">{error}</p>}
      {resultMessage && <p role="status">{resultMessage}</p>}
      {readyRows.length > 0 && (
        <button
          type="button"
          className="logout-button"
          onClick={importReadyOrders}
          disabled={importing || loading}
        >
          {importing
            ? "Importing…"
            : `Import ${readyRows.length} ready ${readyRows.length === 1 ? "order" : "orders"}`}
        </button>
      )}
      {rows?.length === 0 && <p role="status">The CSV has no order rows.</p>}
      {rows?.length > 0 && (
        <div className="table-container">
          <table aria-label="CSV preview results">
            <thead>
              <tr>
                <th>Line</th>
                <th>Order number</th>
                <th>Customer</th>
                <th>Value</th>
                <th>Order date</th>
                <th>Result</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.line}>
                  <td>{row.line}</td>
                  <td>{row.order_number ?? "—"}</td>
                  <td>{row.customer ?? "—"}</td>
                  <td>{row.total_amount == null ? "—" : `${row.currency} ${row.total_amount}`}</td>
                  <td>{orderDay(row.created_at) ?? "—"}</td>
                  <td><strong>{row.status}</strong>{row.reason && ` — ${row.reason}`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function getAttentionOrders(orders, status) {
  return orders.filter((order) => order.status === status).sort((a, b) => {
    const aDate = a.created_at ? Date.parse(a.created_at) : Number.POSITIVE_INFINITY;
    const bDate = b.created_at ? Date.parse(b.created_at) : Number.POSITIVE_INFINITY;
    return (aDate - bDate) || (a.id - b.id);
  });
}

function NeedsAttention({ orders, onSelectOrder, onUpdateStatus }) {
  const [reviewing, setReviewing] = useState(false);
  const [reviewed, setReviewed] = useState([]);
  const [saving, setSaving] = useState(false);
  const groups = [
    {
      title: "Ready to ship",
      orders: getAttentionOrders(orders, "Printed"),
      nextStatus: "Shipped",
      action: "Mark as shipped",
    },
    {
      title: "Waiting to start",
      orders: getAttentionOrders(orders, "Not Started"),
      nextStatus: "Printing",
      action: "Start printing",
    },
  ];

  const queue = groups.flatMap(({ orders: group, nextStatus, action }) =>
    group.map((order) => ({ order, nextStatus, action }))
  );
  const reviewedIds = new Set(reviewed);
  const remaining = queue.filter(({ order }) => !reviewedIds.has(order.id));
  const next = remaining[0];

  function startReview() {
    setReviewed([]);
    setReviewing(true);
  }

  async function confirmReviewAction({ order, nextStatus }) {
    if (!window.confirm(`Change order #${order.order_number} to ${nextStatus}?`)) {
      return;
    }

    setSaving(true);
    try {
      if (await onUpdateStatus(order.id, nextStatus)) {
        setReviewed((previous) => [...previous, order.id]);
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="attention-panel" aria-labelledby="attention-title">
      <div className="orders-heading">
        <h2 id="attention-title">Needs attention</h2>
        <button
          type="button"
          className="logout-button"
          onClick={reviewing ? () => setReviewing(false) : startReview}
          disabled={saving || (!reviewing && queue.length === 0)}
        >
          {reviewing ? "Close review" : "Review today’s orders"}
        </button>
      </div>
      {reviewing && (
        <div className="order-form" aria-label="Order review">
          <h2 aria-live="polite">
            {next ? `${remaining.length} left to review` : "Review complete"}
          </h2>
          {next && (
            <>
              <p key={next.order.id}>
                <button
                  type="button"
                  className="attention-order-link"
                  onClick={() => onSelectOrder(next.order)}
                >
                  #{next.order.order_number}
                </button>
                {" "}{next.order.customer} · {next.order.status}
              </p>
              <div className="order-filters">
                <button type="button" disabled={saving} onClick={() => confirmReviewAction(next)}>
                  {saving ? "Saving…" : next.action}
                </button>
                <button
                  type="button"
                  className="logout-button"
                  disabled={saving}
                  onClick={() => setReviewed((previous) => [...previous, next.order.id])}
                >
                  Skip for now
                </button>
              </div>
            </>
          )}
        </div>
      )}
      <div className="attention-groups">
        {groups.map(({ title, orders: group }) => (
          <div className="summary-card attention-group" key={title}>
            <h3>{title} ({group.length})</h3>
            {group.length === 0 ? (
              <div>No orders</div>
            ) : (
              <ul>
                {group.map((order) => (
                  <li key={order.id}>
                    <button
                      type="button"
                      className="attention-order-link"
                      onClick={() => onSelectOrder(order)}
                    >
                      #{order.order_number}
                    </button>
                    <span>{order.customer}</span>
                    <span className="attention-date">
                      {orderDay(order.created_at) ?? "No date"}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

function App() {
  // Authentication
  const [token, setToken] = useState(null);
  const [page, setPage] = useState("overview");

  // Order state
  const [orders, setOrders] = useState([]);
  const [newOrderId, setNewOrderId] = useState("");
  const [newCustomer, setNewCustomer] = useState("");
  const [loadingOrders, setLoadingOrders] = useState(false);

  // Filters
  const [searchTerm, setSearchTerm] = useState("");
  const [statusFilter, setStatusFilter] = useState("All");
  const [sortBy, setSortBy] = useState("newest");
  const [focusedOrderId, setFocusedOrderId] = useState(null);

  function showAttentionOrder(order) {
    setSearchTerm(String(order.order_number));
    setStatusFilter("All");
    setFocusedOrderId(order.id);
  }

  useEffect(() => {
    if (focusedOrderId === null) return;

    const row = document.getElementById(`order-row-${focusedOrderId}`);
    if (row) {
      row.focus({ preventScroll: true });
      row.scrollIntoView({ block: "nearest" });
    }
    setFocusedOrderId(null);
  }, [focusedOrderId]);

  function handleSessionExpired() {
    setToken(null);
    setPage("overview");
    setOrders([]);
    alert("Your session has expired or is invalid. Please log in again.");
  }

  function handleLogout() {
    setToken(null);
    setPage("overview");
    setOrders([]);
    setNewOrderId("");
    setNewCustomer("");
    setSearchTerm("");
    setStatusFilter("All");
    setSortBy("newest");
  }

  // Load orders after login
  useEffect(() => {
    if (!token) {
      return;
    }

    let cancelled = false;

    async function loadOrders() {
      setLoadingOrders(true);

      try {
        const response = await fetch(`${API_URL}/orders`, {
          headers: {
            Authorization: `Bearer ${token}`,
          },
        });

        if (cancelled) {
          return;
        }

        if (response.status === 401) {
          handleSessionExpired();
          return;
        }

        if (!response.ok) {
          throw new Error("Failed to load orders");
        }

        const data = await response.json();

        if (!cancelled) {
          setOrders(data);
        }
      } catch (error) {
        if (!cancelled) {
          console.error(error);
          alert("Failed to load orders. Please try again.");
        }
      } finally {
        if (!cancelled) {
          setLoadingOrders(false);
        }
      }
    }

    loadOrders();

    return () => {
      cancelled = true;
    };
  }, [token]);

  async function addOrder(event) {
    event.preventDefault();

    const newOrder = {
      order_number: Number(newOrderId),
      customer: newCustomer.trim(),
      status: "Not Started",
    };

    if (
      !Number.isSafeInteger(newOrder.order_number) ||
      newOrder.order_number <= 0 ||
      !newOrder.customer
    ) {
      alert("Please enter a valid Order ID and customer name.");
      return;
    }

    try {
      const response = await fetch(`${API_URL}/orders`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(newOrder),
      });

      if (response.status === 401) {
        handleSessionExpired();
        return;
      }

      if (!response.ok) {
        if (response.status === 409) {
          throw new Error("This Order ID already exists.");
        }

        throw new Error("Failed to add order.");
      }

      const ordersResponse = await fetch(`${API_URL}/orders`, {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });

      if (ordersResponse.status === 401) {
        handleSessionExpired();
        return;
      }

      if (!ordersResponse.ok) {
        throw new Error("Order saved, but failed to refresh the dashboard.");
      }

      const updatedOrders = await ordersResponse.json();

      setOrders(updatedOrders);
      setNewOrderId("");
      setNewCustomer("");
    } catch (error) {
      console.error(error);
      alert(error.message);
    }
  }

  async function updateStatus(orderId, newStatus) {
    try {
      const response = await fetch(`${API_URL}/orders/${orderId}/status`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ status: newStatus }),
      });

      if (response.status === 401) {
        handleSessionExpired();
        return false;
      }

      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.detail || "Failed to update order.");
      }

      const data = await response.json();

      setOrders((previousOrders) =>
        previousOrders.map((order) =>
          order.id === orderId
            ? { ...order, status: data.order.status }
            : order
        )
      );
      return true;
    } catch (error) {
      console.error(error);
      alert(error.message);
      return false;
    }
  }

  async function deleteOrder(orderId, orderNumber) {
    const confirmed = window.confirm(
      `Are you sure you want to delete order #${orderNumber}?`
    );

    if (!confirmed) {
      return;
    }

    try {
      const response = await fetch(`${API_URL}/orders/${orderId}`, {
        method: "DELETE",
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });

      if (response.status === 401) {
        handleSessionExpired();
        return;
      }

      if (!response.ok) {
        throw new Error("Failed to delete order.");
      }

      setOrders((previousOrders) =>
        previousOrders.filter((order) => order.id !== orderId)
      );
    } catch (error) {
      console.error(error);
      alert(error.message);
    }
  }

  // Dashboard statistics
  const totalOrders = orders.length;
  const orderValues = getOrderValues(orders);

  const notStartedCount = orders.filter(
    (order) => order.status === "Not Started"
  ).length;

  const printingCount = orders.filter(
    (order) => order.status === "Printing"
  ).length;

  const printedCount = orders.filter(
    (order) => order.status === "Printed"
  ).length;

  const shippedCount = orders.filter(
    (order) => order.status === "Shipped"
  ).length;

  const completionRate =
    totalOrders > 0
      ? ((shippedCount / totalOrders) * 100).toFixed(1)
      : "0.0";

  // Search, filter and sort
  const filteredOrders = orders
    .filter((order) => {
      const matchesSearch =
        order.customer.toLowerCase().includes(searchTerm.toLowerCase()) ||
        String(order.order_number).includes(searchTerm);

      const matchesStatus =
        statusFilter === "All" || order.status === statusFilter;

      return matchesSearch && matchesStatus;
    })
    .sort((a, b) => {
      if (sortBy === "newest") {
        return b.id - a.id;
      }

      if (sortBy === "oldest") {
        return a.id - b.id;
      }

      if (sortBy === "name") {
        return a.customer.localeCompare(b.customer);
      }

      if (sortBy === "status") {
        return a.status.localeCompare(b.status);
      }

      return 0;
    });

  if (!token) {
    return <Login onLogin={setToken} />;
  }

  return (
    <div className="flow-dashboard">
      <header className="flow-header">
        <div className="flow-brand">
          <div className="flow-logo" aria-hidden="true">
            ↗
          </div>
          <span>flow.</span>
        </div>

        <nav className="flow-navigation" aria-label="Main navigation">
          <button type="button" aria-pressed={page === "overview"} onClick={() => setPage("overview")}>
            Overview
          </button>
          <button type="button" aria-pressed={page === "analytics"} onClick={() => setPage("analytics")}>
            Analytics
          </button>
        </nav>

        <button
          type="button"
          className="logout-button"
          onClick={handleLogout}
        >
          Log out
        </button>
      </header>

      {page === "analytics" ? (
        <>
  <Analytics orders={orders} loading={loadingOrders} />
  <Insights token={token} orders={orders} />
</>
      ) : (
        <>
          <section className="flow-welcome">
            <h1>Business overview</h1>
            <p>Track your orders and business activity in one place.</p>
          </section>

          <section className="summary-container" aria-label="Order statistics">
            <div className="summary-card">
              <h3>Total Orders</h3>
              <p>{totalOrders}</p>
            </div>

            <div className="summary-card">
              <h3>Not Started</h3>
              <p>{notStartedCount}</p>
            </div>

            <div className="summary-card">
              <h3>Printing</h3>
              <p>{printingCount}</p>
            </div>

            <div className="summary-card">
              <h3>Printed</h3>
              <p>{printedCount}</p>
            </div>

            <div className="summary-card">
              <h3>Shipped</h3>
              <p>{shippedCount}</p>
            </div>
          </section>

          <div className="summary-card">
            <h3>Completion Rate</h3>
            <p>{completionRate}%</p>
          </div>

          <section className="summary-container" aria-label="Order value statistics">
            <div className="summary-card">
              <h3>Total Order Value</h3>
              {orderValues.length === 0
                ? <p>{loadingOrders ? "Loading…" : "No priced orders yet"}</p>
                : orderValues.map(({ currency, total }) => <p key={currency}>{total}</p>)}
            </div>

            <div className="summary-card">
              <h3>Average Order Value</h3>
              {orderValues.length === 0
                ? <p>{loadingOrders ? "Loading…" : "No priced orders yet"}</p>
                : orderValues.map(({ currency, average }) => <p key={currency}>{average}</p>)}
            </div>
          </section>

          <NeedsAttention
            orders={orders}
            onSelectOrder={showAttentionOrder}
            onUpdateStatus={updateStatus}
          />

          <section className="order-form">
            <h2>Add New Order</h2>

            <form onSubmit={addOrder}>
              <input
                type="number"
                min="1"
                step="1"
                placeholder="Order ID"
                aria-label="Order ID"
                value={newOrderId}
                onChange={(event) => setNewOrderId(event.target.value)}
                required
              />

              <input
                type="text"
                placeholder="Customer Name"
                aria-label="Customer Name"
                value={newCustomer}
                onChange={(event) => setNewCustomer(event.target.value)}
                required
              />

              <input
                type="text"
                value="Not Started"
                aria-label="Initial order status"
                disabled
                title="New orders always start as Not Started"
              />

              <button type="submit">Add Order</button>
            </form>
          </section>

          <OrderCsvPreview
            token={token}
            onSessionExpired={handleSessionExpired}
            onImported={(imported) => setOrders((current) => {
              const updated = new Map(current.map((order) => [order.id, order]));
              for (const order of imported) {
                if (!updated.has(order.id)) updated.set(order.id, order);
              }
              return [...updated.values()];
            })}
          />

          <section className="orders-section">
            <div className="orders-heading">
              <h2>Customer Orders</h2>
              <span className="order-count">{totalOrders} total</span>
            </div>

            <div className="order-filters">
              <input
                type="text"
                placeholder="Search customer or order ID..."
                aria-label="Search orders"
                value={searchTerm}
                onChange={(event) => setSearchTerm(event.target.value)}
              />

              <select
                aria-label="Filter by status"
                value={statusFilter}
                onChange={(event) => setStatusFilter(event.target.value)}
              >
                <option value="All">All Statuses</option>
                <option value="Not Started">Not Started</option>
                <option value="Printing">Printing</option>
                <option value="Printed">Printed</option>
                <option value="Shipped">Shipped</option>
              </select>

              <select
                aria-label="Sort orders"
                value={sortBy}
                onChange={(event) => setSortBy(event.target.value)}
              >
                <option value="newest">Newest First</option>
                <option value="oldest">Oldest First</option>
                <option value="name">Customer A-Z</option>
                <option value="status">Status A-Z</option>
              </select>
            </div>

            <div className="table-container">
              <table>
                <thead>
                  <tr>
                    <th>Order ID</th>
                    <th>Customer</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>

                <tbody>
                  {loadingOrders ? (
                    <tr>
                      <td colSpan={4} className="empty-state">
                        Loading orders...
                      </td>
                    </tr>
                  ) : filteredOrders.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="empty-state">
                        <div className="empty-state-content">
                          <div className="empty-state-icon" aria-hidden="true">
                            ◎
                          </div>

                          <h3>
                            {orders.length === 0
                              ? "No orders yet"
                              : "No matching orders"}
                          </h3>

                          <p>
                            {orders.length === 0
                              ? "Create your first order above to get started."
                              : "Try changing your search or filters."}
                          </p>
                        </div>
                      </td>
                    </tr>
                  ) : (
                    filteredOrders.map((order) => (
                      <tr key={order.id} id={`order-row-${order.id}`} tabIndex={-1}>
                        <td className="order-id">#{order.order_number}</td>
                        <td>{order.customer}</td>

                        <td>
                          <select
                            aria-label={`Status for order ${order.order_number}`}
                            value={order.status}
                            onChange={(event) =>
                              updateStatus(order.id, event.target.value)
                            }
                            disabled={order.status === "Shipped"}
                          >
                            <option value={order.status}>{order.status}</option>

                            {order.status === "Not Started" && (
                              <option value="Printing">Printing</option>
                            )}

                            {order.status === "Printing" && (
                              <option value="Printed">Printed</option>
                            )}

                            {order.status === "Printed" && (
                              <option value="Shipped">Shipped</option>
                            )}
                          </select>
                        </td>

                        <td>
                          <button
                            type="button"
                            className="delete-button"
                            onClick={() =>
                              deleteOrder(order.id, order.order_number)
                            }
                          >
                            Delete
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </div>
  );
}

export default App;