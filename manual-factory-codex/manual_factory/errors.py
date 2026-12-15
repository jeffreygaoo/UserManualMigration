from typing import Any


class FactoryError(Exception):
    def __init__(self, code, message, details: dict[str, Any] | None = None, *, status: int | None = None):
        self.code = code
        self.details = details
        self.status = status
        super().__init__(message)

    def as_dict(self):
        error = {"code": self.code, "message": str(self)}
        if self.details is not None:
            error["details"] = self.details
        return error


def diagnostic(code, message, severity="WARNING", file=None):
    return dict(code=code, severity=severity, message=message, file=file,
                suggested_action="Review the identified source or project change.")
