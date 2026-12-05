import csv
import io

from decimal import Decimal
from typing import Literal

import psycopg
import os
from psycopg.errors import UniqueViolation

from fastapi import FastAPI, HTTPException, Depends, Request
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from starlette.concurrency import run_in_threadpool
from fastapi.middleware.cors import CORSMiddleware
from pydantic import AwareDatetime, BaseModel, EmailStr, Field, ValidationError
from backend.analytics import generate_insights
from backend.auth import (
    hash_password,
    verify_password,
    create_access_token,
    verify_access_token,
)
from backend.order_workflow import can_update_status


# APPLICATION

app = FastAPI()

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173",
        "http://localhost:5174",
        "http://127.0.0.1:5173",
        "http://127.0.0.1:5174",
    ],
    allow_credentials=False,
    allow_methods=["GET", "POST", "PUT", "DELETE"],
    allow_headers=["*"],
)


# DATABASE CONNECTION

def get_connection():
    database_url = os.getenv("DATABASE_URL")
    environment = os.getenv("APP_ENV", "development").lower()

    if database_url:
        return psycopg.connect(database_url)

    if environment == "production":
        raise RuntimeError(
            "DATABASE_URL must be configured in production."
        )

    return psycopg.connect(
        dbname="orderflow_db",
        user="anthonysoltvedt",
    )


# JWT AUTHENTICATION

bearer_scheme = HTTPBearer(auto_error=False)


def get_current_user_id(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
) -> int:
    if credentials is None:
        raise HTTPException(
            status_code=401,
            detail="Authentication required",
            headers={"WWW-Authenticate": "Bearer"},
        )

    user_id = verify_access_token(credentials.credentials)

    if user_id is None:
        raise HTTPException(
            status_code=401,
            detail="Invalid or expired token",
            headers={"WWW-Authenticate": "Bearer"},
        )

    with get_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT id FROM users WHERE id = %s",
                (user_id,),
            )
            existing_user = cursor.fetchone()

    if existing_user is None:
        raise HTTPException(
            status_code=401,
            detail="User account no longer exists",
            headers={"WWW-Authenticate": "Bearer"},
        )

    return user_id


# DATA MODELS

class Order(BaseModel):
    order_number: int = Field(gt=0, le=2_147_483_647)
    total_amount: Decimal | None = Field(default=None, ge=0, max_digits=12, decimal_places=2)
    currency: str | None = Field(default=None, pattern=r"^[A-Z]{3}$")
    created_at: AwareDatetime | None = None
    customer: str
    status: Literal[
        "Not Started",
        "Printing",
        "Printed",
        "Shipped",
    ]


class StatusUpdate(BaseModel):
    status: Literal[
        "Not Started",
        "Printing",
        "Printed",
        "Shipped",
    ]


class UserRegister(BaseModel):
    email: EmailStr
    password: str = Field(min_length=12, max_length=128)


class UserLogin(BaseModel):
    email: EmailStr
    password: str


# USER REGISTRATION

@app.post("/register", status_code=201)
def register_user(user: UserRegister):
    email = str(user.email).lower()
    hashed_password = hash_password(user.password)

    try:
        with get_connection() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    INSERT INTO users (email, password_hash)
                    VALUES (%s, %s)
                    RETURNING id
                    """,
                    (email, hashed_password),
                )
                user_id = cursor.fetchone()[0]

    except UniqueViolation:
        raise HTTPException(
            status_code=409,
            detail="Email already registered",
        )

    return {
        "message": "User registered successfully",
        "user": {
            "id": user_id,
            "email": email,
        },
    }


# USER LOGIN

@app.post("/login")
def login_user(user: UserLogin):
    email = str(user.email).lower()

    with get_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                SELECT id, email, password_hash
                FROM users
                WHERE email = %s
                """,
                (email,),
            )
            row = cursor.fetchone()

    if row is None:
        raise HTTPException(
            status_code=401,
            detail="Invalid email or password",
        )

    user_id, stored_email, stored_hash = row

    if not verify_password(user.password, stored_hash):
        raise HTTPException(
            status_code=401,
            detail="Invalid email or password",
        )

    access_token = create_access_token(user_id)

    return {
        "message": "Login successful",
        "access_token": access_token,
        "token_type": "bearer",
        "user": {
            "id": user_id,
            "email": stored_email,
        },
    }


# HOME

@app.get("/")
def home():
    return {"message": "Welcome to OrderFlow"}


# CURRENT AUTHENTICATED USER

@app.get("/me")
def get_my_profile(
    user_id: int = Depends(get_current_user_id),
):
    return {
        "message": "Authentication successful",
        "user_id": user_id,
    }


# ORDER MONITORING - SUMMARY

	# ORDER MONITORING - SUMMARY

@app.get("/orders/summary")
def get_order_summary(
    user_id: int = Depends(get_current_user_id),
):
    # Connect to PostgreSQL
    with get_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                SELECT status, COUNT(*)
                FROM orders
                WHERE owner_id = %s
                GROUP BY status
                """,
                (user_id,),
            )

            rows = cursor.fetchall()

    # Initialise every order status with zero
    status_counts = {
        "Not Started": 0,
        "Printing": 0,
        "Printed": 0,
        "Shipped": 0,
    }

    # Update counts using the database results
    for status, count in rows:
        status_counts[status] = count

    # Return the summary as JSON
    return {
        "status_counts": status_counts
    }


# GET ALL ORDERS - ONLY THE USER'S OWN ORDERS


CSV_COLUMNS = ("order_number", "customer", "total_amount", "currency", "created_at")
MAX_CSV_BYTES = 256 * 1024
MAX_CSV_ROWS = 1000


def parse_order_csv(text: str):
    reader = csv.reader(io.StringIO(text, newline=""), strict=True)
    results = []
    try:
        header = [column.strip() for column in next(reader, [])]
        if len(header) != len(CSV_COLUMNS) or set(header) != set(CSV_COLUMNS):
            raise HTTPException(
                status_code=422,
                detail="Use these CSV headers: " + ", ".join(CSV_COLUMNS),
            )

        while True:
            line = reader.line_num + 1
            values = next(reader, None)
            if values is None:
                break
            if not values or (len(values) == 1 and not values[0].strip()):
                continue
            if len(results) >= MAX_CSV_ROWS:
                raise HTTPException(status_code=413, detail="CSV must have at most 1,000 orders.")

            row = {"line": line, "order_number": None, "status": "Invalid", "reason": ""}
            if len(values) != len(header):
                row["reason"] = "Row must have exactly five fields."
            else:
                fields = dict(zip(header, (value.strip() for value in values)))
                row["order_number"] = fields["order_number"]
                if not 1 <= len(fields["customer"]) <= 100:
                    row["reason"] = "Customer name must contain 1–100 characters."
                else:
                    try:
                        order = Order(**fields, status="Not Started")
                    except ValidationError as error:
                        row["reason"] = "; ".join(
                            f"{item['loc'][0]}: {item['msg']}"
                            for item in error.errors(include_input=False)
                        )
                    else:
                        row.update(order.model_dump(mode="json", exclude={"status"}))
                        row["status"] = "Ready"
            results.append(row)
    except csv.Error:
        raise HTTPException(status_code=422, detail="Malformed CSV. Check quoted fields.") from None

    return results


@app.post("/orders/csv/preview")
async def preview_order_csv(
    request: Request,
    user_id: int = Depends(get_current_user_id),
):
    text = await read_order_csv(request)
    return await run_in_threadpool(build_order_csv_preview, text, user_id)


@app.post("/orders/csv/import")
async def import_order_csv(
    request: Request,
    user_id: int = Depends(get_current_user_id),
):
    text = await read_order_csv(request, max_bytes=2 * MAX_CSV_BYTES)
    return await run_in_threadpool(save_order_csv, text, user_id)


async def read_order_csv(request: Request, max_bytes: int = MAX_CSV_BYTES):
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > max_bytes:
            raise HTTPException(status_code=413, detail=f"CSV must be at most {max_bytes // 1024} KiB.")
        body.extend(chunk)

    try:
        return body.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise HTTPException(status_code=422, detail="Save the CSV as UTF-8.") from None

def save_order_csv(text: str, user_id: int):
    rows = parse_order_csv(text)
    imported_orders = []

    with get_connection() as connection:
        with connection.cursor() as cursor:
            # A consistent lock order avoids deadlocks between overlapping imports.
            ready_rows = sorted(
                (row for row in rows if row["status"] == "Ready"),
                key=lambda row: row["order_number"],
            )
            for row in ready_rows:
                cursor.execute(
                    """
                    INSERT INTO orders
                        (order_number, customer, status, owner_id,
                         total_amount, currency, created_at)
                    VALUES (%s, %s, 'Not Started', %s, %s, %s, %s)
                    ON CONFLICT (owner_id, order_number) DO NOTHING
                    RETURNING id
                    """,
                    (
                        row["order_number"],
                        row["customer"],
                        user_id,
                        row["total_amount"],
                        row["currency"],
                        row["created_at"],
                    ),
                )
                inserted = cursor.fetchone()
                if inserted is None:
                    row.update(status="Duplicate", reason="Order number already exists in your account.")
                    continue

                row["status"] = "Imported"
                imported_orders.append({
                    "id": inserted[0],
                    "order_number": row["order_number"],
                    "customer": row["customer"],
                    "status": "Not Started",
                    "total_amount": row["total_amount"],
                    "currency": row["currency"],
                    "created_at": row["created_at"],
                })

    return {"rows": rows, "imported_orders": imported_orders}


def build_order_csv_preview(text: str, user_id: int):
    rows = parse_order_csv(text)
    numbers = {row["order_number"] for row in rows if row["status"] == "Ready"}
    existing = set()
    if numbers:
        with get_connection() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    "SELECT order_number FROM orders WHERE owner_id = %s AND order_number = ANY(%s)",
                    (user_id, sorted(numbers)),
                )
                existing = {number for (number,) in cursor.fetchall()}

    seen = set()
    for row in rows:
        if row["status"] != "Ready":
            continue
        number = row["order_number"]
        if number in existing:
            row.update(status="Duplicate", reason="Order number already exists in your account.")
        elif number in seen:
            row.update(status="Duplicate", reason="Order number repeats an earlier row in this file.")
        seen.add(number)

    return {"rows": rows}


@app.get("/orders")
def get_orders(
    user_id: int = Depends(get_current_user_id),
):
    with get_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                SELECT id, order_number, customer, status, total_amount, currency, created_at
                FROM orders
                WHERE owner_id = %s
                ORDER BY id
                """,
                (user_id,),
            )
            rows = cursor.fetchall()

    return [
        {
            "id": row[0],
            "order_number": row[1],
            "customer": row[2],
            "status": row[3],
            "total_amount": str(row[4]) if row[4] is not None else None,
            "currency": row[5],
            "created_at": row[6],
        }
        for row in rows
    ]



# GET ONE ORDER - OWNERSHIP REQUIRED

@app.get("/orders/{order_id}")
def get_order(
    order_id: int,
    user_id: int = Depends(get_current_user_id),
):
    with get_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                SELECT id, customer, status
                FROM orders
                WHERE id = %s AND owner_id = %s
                """,
                (order_id, user_id),
            )
            row = cursor.fetchone()

    if row is None:
        raise HTTPException(
            status_code=404,
            detail="Order not found",
        )

    return {
        "id": row[0],
        "customer": row[1],
        "status": row[2],
    }


# CREATE ORDER - AUTOMATIC OWNER ASSIGNMENT



@app.post("/orders", status_code=201)
def create_order(
    order: Order,
    user_id: int = Depends(get_current_user_id),
):
    try:
        with get_connection() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    INSERT INTO orders
                        (order_number, customer, status, owner_id,
                         total_amount, currency, created_at)
                    VALUES (%s, %s, %s, %s, %s, %s, %s)
                    RETURNING id, order_number, customer, status
                    """,
                    (
                        order.order_number,
                        order.customer,
                        order.status,
                        user_id,
                        order.total_amount,
                        order.currency,
                        order.created_at,
                    ),
                )

                row = cursor.fetchone()

    except UniqueViolation:
        raise HTTPException(
            status_code=409,
            detail="This order number already exists in your account.",
        )

    return {
        "message": "Order created",
        "order": {
            "id": row[0],
            "order_number": row[1],
            "customer": row[2],
            "status": row[3],
        },
    }




# UPDATE ORDER STATUS - OWNERSHIP REQUIRED

@app.put("/orders/{order_id}/status")
def update_order_status(
    order_id: int,
    update: StatusUpdate,
    user_id: int = Depends(get_current_user_id),
):
    with get_connection() as connection:
        with connection.cursor() as cursor:

            cursor.execute(
                """
                SELECT status
                FROM orders
                WHERE id = %s AND owner_id = %s
                FOR UPDATE
                """,
                (order_id, user_id),
            )

            row = cursor.fetchone()

            if row is None:
                raise HTTPException(
                    status_code=404,
                    detail="Order not found",
                )

            current_status = row[0]

            if not can_update_status(
                current_status,
                update.status,
            ):
                raise HTTPException(
                    status_code=400,
                    detail=(
                        f"Cannot change status from "
                        f"{current_status} to {update.status}"
                    ),
                )

            cursor.execute(
                """
                UPDATE orders
                SET status = %s
                WHERE id = %s AND owner_id = %s
                RETURNING id, order_number, customer, status
                """,
                (
                    update.status,
                    order_id,
                    user_id,
                ),
            )

            updated_order = cursor.fetchone()

    return {
        "message": "Order status updated",
        "order": {
            "id": updated_order[0],
            "order_number": updated_order[1],
            "customer": updated_order[2],
            "status": updated_order[3],
        },
    }


# DELETE ORDER - OWNERSHIP REQUIRED

@app.delete("/orders/{order_id}")
def delete_order(
    order_id: int,
    user_id: int = Depends(get_current_user_id),
):
    with get_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                DELETE FROM orders
                WHERE id = %s AND owner_id = %s
                RETURNING id, order_number, customer, status
                """,
                (order_id, user_id),
            )

            row = cursor.fetchone()

    if row is None:
        raise HTTPException(
            status_code=404,
            detail="Order not found",
        )

    return {
        "message": "Order deleted",
        "order": {
            "id": row[0],
            "order_number": row[1],
            "customer": row[2],
            "status": row[3],
        },
    }
# BUSINESS ANALYTICS - SUMMARY

@app.get("/analytics/summary")
def get_analytics_summary(
    user_id: int = Depends(get_current_user_id),
):
    with get_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                SELECT
                    COUNT(*),
                    COUNT(*) FILTER (
                        WHERE status != 'Shipped'
                    ),
                    COUNT(*) FILTER (
                        WHERE status = 'Shipped'
                    ),
                    COALESCE(SUM(total_amount) FILTER (
                        WHERE currency = 'GBP'
                    ), 0),
                    COALESCE(AVG(total_amount) FILTER (
                        WHERE currency = 'GBP'
                    ), 0),
                    COUNT(total_amount) FILTER (
                        WHERE currency = 'GBP'
                    )
                FROM orders
                WHERE owner_id = %s
                """,
                (user_id,),
            )

            row = cursor.fetchone()

    return {
        "total_orders": row[0],
        "pending_orders": row[1],
        "completed_orders": row[2],
        "total_revenue": str(round(row[3], 2)),
        "average_order_value": str(round(row[4], 2)),
        "priced_orders": row[5],
        "currency": "GBP",
    }
# BUSINESS ANALYTICS - INSIGHTS

@app.get("/analytics/insights")
def get_analytics_insights(
    user_id: int = Depends(get_current_user_id),
):
    summary = get_analytics_summary(user_id)

    return {
        "insights": generate_insights(summary)
    }