from functools import lru_cache
import ssl
from urllib.parse import parse_qsl, quote_plus, urlencode, urlsplit, urlunsplit

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Environment-based configuration for SmartCare HMS API."""

    APP_NAME: str = "SmartCare Hospital Management System"
    APP_VERSION: str = "1.0.0"
    APP_ENV: str = "development"
    APP_SECRET_KEY: str = ""

    # JWT authentication configuration (JWT_SECRET_KEY falls back to APP_SECRET_KEY)
    JWT_SECRET_KEY: str = ""
    JWT_ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 60

    CORS_ORIGINS: str = "http://localhost:5173,http://127.0.0.1:5173"

    # Optional single connection URL for Cloud MySQL (e.g. Aiven, Railway, TiDB Cloud).
    # When set, this overrides DB_HOST / DB_PORT / DB_NAME / DB_USER / DB_PASSWORD.
    DATABASE_URL: str = ""
    DB_SSL: bool = False

    DB_HOST: str = "localhost"
    DB_PORT: int = 3306
    DB_NAME: str = "smartcare_db"
    DB_USER: str = ""
    DB_PASSWORD: str = ""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=True,
        extra="ignore",
    )

    @property
    def cors_origins_list(self) -> list[str]:
        return [
            origin.strip()
            for origin in self.CORS_ORIGINS.split(",")
            if origin.strip()
        ]

    @property
    def jwt_signing_key(self) -> str:
        """Return the configured secret key used for signing and verifying JWTs."""
        key = self.JWT_SECRET_KEY or self.APP_SECRET_KEY
        if not key:
            raise ValueError(
                "Neither JWT_SECRET_KEY nor APP_SECRET_KEY is configured in backend/.env."
            )
        return key

    @property
    def _normalized_url_and_ssl(self) -> tuple[str, bool]:
        """Parse DATABASE_URL (if set), normalize scheme for PyMySQL, and detect SSL."""
        raw_url = self.DATABASE_URL.strip()
        if not raw_url:
            encoded_user = quote_plus(self.DB_USER)
            encoded_password = quote_plus(self.DB_PASSWORD)
            url = (
                f"mysql+pymysql://{encoded_user}:{encoded_password}"
                f"@{self.DB_HOST}:{self.DB_PORT}/{self.DB_NAME}"
                "?charset=utf8mb4"
            )
            return url, self.DB_SSL

        if raw_url.startswith("mysql://"):
            raw_url = "mysql+pymysql://" + raw_url[len("mysql://") :]

        parts = urlsplit(raw_url)
        query_items = parse_qsl(parts.query, keep_blank_values=True)
        filtered_items: list[tuple[str, str]] = []
        ssl_required = self.DB_SSL
        has_charset = False

        for k, v in query_items:
            key_lower = k.lower()
            val_lower = v.lower()
            # Strip SSL query params that PyMySQL does not accept directly in the URL.
            if key_lower in {"ssl-mode", "sslmode", "ssl_mode", "ssl"}:
                if val_lower not in {"disabled", "disable", "false", "0", "off"}:
                    ssl_required = True
                continue
            if key_lower == "charset":
                has_charset = True
            filtered_items.append((k, v))

        if not has_charset:
            filtered_items.append(("charset", "utf8mb4"))

        normalized = urlunsplit(
            (
                parts.scheme,
                parts.netloc,
                parts.path,
                urlencode(filtered_items),
                parts.fragment,
            )
        )
        return normalized, ssl_required

    @property
    def database_url(self) -> str:
        """Build a properly escaped SQLAlchemy PyMySQL connection URL."""
        url, _ = self._normalized_url_and_ssl
        return url

    @property
    def database_ssl_enabled(self) -> bool:
        """Return True if TLS/SSL should be enabled for the MySQL connection."""
        _, ssl_required = self._normalized_url_and_ssl
        return ssl_required

    def get_connect_args(self, timeout: int = 10) -> dict:
        """Build PyMySQL connect_args with timeout and optional TLS context."""
        args: dict = {"connect_timeout": timeout}
        if self.database_ssl_enabled:
            args["ssl"] = ssl.create_default_context()
        return args


@lru_cache
def get_settings() -> Settings:
    return Settings()


settings = get_settings()
