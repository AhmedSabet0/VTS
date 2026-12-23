"""Database tables. Works on PostgreSQL (production) and SQLite (local tests)."""

import datetime as dt

from sqlalchemy import JSON, Boolean, DateTime, Float, Integer, String, Text, Index
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

from . import config


def utcnow():
    return dt.datetime.now(dt.timezone.utc)


class Base(DeclarativeBase):
    pass


class User(Base):
    __tablename__ = "users"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    username: Mapped[str] = mapped_column(String(64), unique=True)
    pw_hash: Mapped[str] = mapped_column(String(200))
    role: Mapped[str] = mapped_column(String(16), default="viewer")
    failed: Mapped[int] = mapped_column(Integer, default=0)
    locked_until: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class DeviceCfg(Base):
    __tablename__ = "device_cfg"
    name: Mapped[str] = mapped_column(String(80), primary_key=True)
    ip: Mapped[str | None] = mapped_column(String(64), nullable=True)
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    maintenance: Mapped[bool] = mapped_column(Boolean, default=False)
    snmp_version: Mapped[str] = mapped_column(String(4), default="")  # "", "2c", "3"
    community: Mapped[str | None] = mapped_column(Text, nullable=True)  # encrypted
    v3_user: Mapped[str | None] = mapped_column(String(64), nullable=True)
    v3_level: Mapped[str] = mapped_column(String(16), default="authPriv")
    v3_auth_proto: Mapped[str] = mapped_column(String(8), default="SHA")
    v3_auth_key: Mapped[str | None] = mapped_column(Text, nullable=True)  # encrypted
    v3_priv_proto: Mapped[str] = mapped_column(String(8), default="AES")
    v3_priv_key: Mapped[str | None] = mapped_column(Text, nullable=True)  # encrypted
    port_overrides: Mapped[dict] = mapped_column(JSON, default=dict)


class HostCfg(Base):
    __tablename__ = "host_cfg"
    key: Mapped[str] = mapped_column(String(120), primary_key=True)
    ping: Mapped[bool] = mapped_column(Boolean, default=True)


class Sample(Base):
    __tablename__ = "samples"
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    ts: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    obj: Mapped[str] = mapped_column(String(140))
    metric: Mapped[str] = mapped_column(String(24))
    value: Mapped[float] = mapped_column(Float)
    __table_args__ = (Index("ix_samples_obj_metric_ts", "obj", "metric", "ts"),)


class Trend(Base):
    __tablename__ = "trends"
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    hour: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True))
    obj: Mapped[str] = mapped_column(String(140))
    metric: Mapped[str] = mapped_column(String(24))
    vmin: Mapped[float] = mapped_column(Float)
    vavg: Mapped[float] = mapped_column(Float)
    vmax: Mapped[float] = mapped_column(Float)
    __table_args__ = (Index("ix_trends_obj_metric_hour", "obj", "metric", "hour"),)


class Problem(Base):
    __tablename__ = "problems"
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    key: Mapped[str] = mapped_column(String(200), index=True)
    obj: Mapped[str] = mapped_column(String(140))
    site: Mapped[str | None] = mapped_column(String(40), nullable=True)
    severity: Mapped[str] = mapped_column(String(12))
    title: Mapped[str] = mapped_column(String(300))
    started: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    ended: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    suppressed_by: Mapped[str | None] = mapped_column(String(80), nullable=True)
    acked_by: Mapped[str | None] = mapped_column(String(64), nullable=True)
    incident_id: Mapped[int | None] = mapped_column(Integer, nullable=True)


class Incident(Base):
    __tablename__ = "incidents"
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    device: Mapped[str] = mapped_column(String(80))
    site: Mapped[str | None] = mapped_column(String(40), nullable=True)
    started: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    ended: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    status: Mapped[str] = mapped_column(String(16), default="open")  # open, recovered, closed
    plan: Mapped[dict] = mapped_column(JSON, default=dict)
    steps: Mapped[list] = mapped_column(JSON, default=list)  # per-step state
    log: Mapped[list] = mapped_column(JSON, default=list)
    drill: Mapped[bool] = mapped_column(Boolean, default=False)


class LogEvent(Base):
    """One normalized syslog line, SNMP trap or SD-WAN event."""
    __tablename__ = "log_events"
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    ts: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    src: Mapped[str] = mapped_column(String(64))          # sender IP or "vmanage"
    device: Mapped[str | None] = mapped_column(String(80), nullable=True)
    site: Mapped[str | None] = mapped_column(String(40), nullable=True)
    severity: Mapped[int] = mapped_column(Integer, default=6)   # syslog 0 (emergency) .. 7 (debug)
    source: Mapped[str] = mapped_column(String(12), default="syslog")  # syslog, trap, sdwan
    etype: Mapped[str] = mapped_column(String(24), default="other")
    port: Mapped[str | None] = mapped_column(String(40), nullable=True)
    code: Mapped[str | None] = mapped_column(String(80), nullable=True)  # %LINK-3-UPDOWN, logid, EventID
    msg: Mapped[str] = mapped_column(Text)
    __table_args__ = (Index("ix_log_ts", "ts"), Index("ix_log_dev_ts", "device", "ts"), Index("ix_log_etype_ts", "etype", "ts"))


class Finding(Base):
    """A correlated root-cause finding built from logs, polling and the topology."""
    __tablename__ = "findings"
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    key: Mapped[str] = mapped_column(String(200), index=True)
    kind: Mapped[str] = mapped_column(String(24))
    severity: Mapped[str] = mapped_column(String(12))
    title: Mapped[str] = mapped_column(String(300))
    root: Mapped[str | None] = mapped_column(String(160), nullable=True)
    site: Mapped[str | None] = mapped_column(String(40), nullable=True)
    started: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    ended: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    detail: Mapped[dict] = mapped_column(JSON, default=dict)     # explanation, impact, actions, metrics
    evidence: Mapped[list] = mapped_column(JSON, default=list)   # log lines and measurements
    ai_summary: Mapped[str | None] = mapped_column(Text, nullable=True)
    ai_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class Setting(Base):
    __tablename__ = "settings"
    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    value: Mapped[dict] = mapped_column(JSON)


class Audit(Base):
    __tablename__ = "audit"
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    ts: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    user: Mapped[str] = mapped_column(String(64))
    action: Mapped[str] = mapped_column(String(64))
    detail: Mapped[str] = mapped_column(Text, default="")


engine = create_async_engine(config.DATABASE_URL, pool_pre_ping=True)
Session = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)


async def init_db():
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
        # The console's change set is not stored any more: it lives in the browser tab that made
        # it. A database written by the previous build still carries the table it used, so drop it.
        await conn.exec_driver_sql("DROP TABLE IF EXISTS sim_changes")
