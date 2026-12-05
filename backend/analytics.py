def generate_insights(summary):
    insights = []

    total = summary["total_orders"]
    pending = summary["pending_orders"]
    completed = summary["completed_orders"]

    if total == 0:
        return [{
            "type": "info",
            "title": "Not enough data",
            "message": "Import orders to unlock business insights."
        }]

    pending_rate = (pending / total) * 100
    completion_rate = (completed / total) * 100

    # Outstanding orders
    if pending_rate >= 50:
        insights.append({
            "type": "warning",
            "title": "Outstanding orders",
            "message": (
                f"{pending} orders are awaiting completion "
                f"({pending_rate:.1f}% of all orders). "
                "Review your outstanding orders."
            )
        })

    # Completion performance
    insights.append({
        "type": "info",
        "title": "Order completion",
        "message": (
            f"Your order completion rate is "
            f"{completion_rate:.1f}%."
        )
    })

    # Order value performance
    if summary["priced_orders"] > 0:
        insights.append({
            "type": "info",
            "title": "Order performance",
            "message": (
                f"Your average order value is "
                f"GBP {summary['average_order_value']}."
            )
        })

    # Data coverage
    if summary["priced_orders"] < total:
        insights.append({
            "type": "info",
            "title": "Incomplete GBP price coverage",
            "message": (
                "Some orders have missing prices "
                "or use another currency."
            )
        })

    return insights