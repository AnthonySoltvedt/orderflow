
import os
from datetime import datetime, timezone
from getpass import getpass
import requests
from pathlib import Path
from dotenv import load_dotenv

load_dotenv(Path(__file__).resolve().parent / ".env")





WOOCOMMERCE_URL = os.getenv("WOOCOMMERCE_URL", "").rstrip("/")
CONSUMER_KEY = os.getenv("WOOCOMMERCE_CONSUMER_KEY", "")
CONSUMER_SECRET = os.getenv("WOOCOMMERCE_CONSUMER_SECRET", "")


def fetch_orders(import_mode=False, token=None):
    if import_mode and not token:
        raise ValueError("A Flow access token is required to import orders.")
    if not all([WOOCOMMERCE_URL, CONSUMER_KEY, CONSUMER_SECRET]):
        print("WooCommerce settings are missing.")
        return

    endpoint = f"{WOOCOMMERCE_URL}/wp-json/wc/v3/orders"

    response = requests.get(
        endpoint,
        auth=(CONSUMER_KEY, CONSUMER_SECRET),
        params={"per_page": 5},
        timeout=30,
    )

    if response.status_code == 503:
        print("WooCommerce is temporarily unavailable (HTTP 503).")
        print("No orders were fetched or imported. Try again later.")
        return

    if response.status_code == 401:
        print("WooCommerce authentication failed.")
        try:
            error_data = response.json()
            print("Error code:", error_data.get("code", "Unknown"))
            print("Error message:", error_data.get("message", "Unknown"))
        except ValueError:
            print("The server did not return a JSON error.")
        return



    response.raise_for_status()
    orders = response.json()

    if not isinstance(orders, list):
        raise RuntimeError("Unexpected WooCommerce response.")

    print(f"Successfully fetched {len(orders)} orders.")



    for order in orders:
        if not is_eligible_order(order):
            print(f"Order #{order['id']} is not eligible - skipped")
            continue

        try:
            transformed = transform_order(order)
        except ValueError:
            print(f"Invalid creation date for order #{order['id']} - skipped")
            continue

        if not validate_order(transformed):
            print(f"Invalid order #{transformed['order_number']} - skipped")
            continue

        if not import_mode:
            print("IMPORT PREVIEW — no database changes")
        print(f"Order #{transformed['order_number']}")
        print(f"Production status: {transformed['status']}")
        print(f"Customer name present: {bool(transformed['customer'])}")
        print(f"Order total: {transformed['total_amount']} {transformed['currency']}")
        print(f"Created at: {transformed['created_at']}")
        print("---")
        if import_mode:
            import_order(transformed, token)



def transform_order(order):
    billing = order.get("billing") or {}

    first_name = billing.get("first_name") or ""
    last_name = billing.get("last_name") or ""

    customer = f"{first_name} {last_name}".strip()

    created_at = order.get("date_created_gmt")
    if created_at:
        timestamp = datetime.fromisoformat(created_at)
        if timestamp.tzinfo is None:
            timestamp = timestamp.replace(tzinfo=timezone.utc)
        created_at = timestamp.astimezone(timezone.utc).isoformat()

    return {
        "order_number": order["id"],
        "customer": customer,
        "status": "Not Started",
        "total_amount": order.get("total"),
        "currency": order.get("currency"),
        "created_at": created_at,
    }


def validate_order(order):
    if type(order.get("order_number")) is not int or order["order_number"] <= 0:
        return False

    customer = order.get("customer")
    if not isinstance(customer, str) or not customer.strip():
        return False

    valid_statuses = [
        "Not Started",
        "Printing",
        "Printed",
        "Shipped"
    ]

    if order.get("status") not in valid_statuses:
        return False

    return True

def is_eligible_order(order):
    if order.get("currency") != "GBP":
        return False

    if order.get("status") not in ["processing", "completed"]:
        return False

    if order.get("refunds"):
        return False

    return True


def import_order(order, token):
    endpoint = "http://127.0.0.1:8000/orders"

    try:
        response = requests.post(
            endpoint,
            json=order,
            headers={"Authorization": f"Bearer {token}"},
            timeout=30
        )

        if response.status_code == 201 or response.status_code == 200:
            print(f"Order #{order['order_number']} imported successfully")

        elif response.status_code == 409:
            print(f"Order #{order['order_number']} already exists - skipped")

        else:
            print(
                f"Order #{order['order_number']} failed: "
                f"HTTP {response.status_code}"
            )

    except requests.exceptions.RequestException as error:
        print(f"Could not import order #{order['order_number']}: {error}")



if __name__ == "__main__":
    import sys

    if "--import" in sys.argv:
        print("IMPORT MODE ENABLED")
        confirmation = input(
            "Type IMPORT to confirm database changes: "
        )

        if confirmation == "IMPORT":
            token = getpass("Flow access token: ").strip()
            if token:
                fetch_orders(import_mode=True, token=token)
            else:
                print("Import cancelled. No access token entered.")
        else:
            print("Import cancelled.")
    else:
        fetch_orders()
