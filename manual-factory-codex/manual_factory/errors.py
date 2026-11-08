class FactoryError(Exception):
    def __init__(self, code, message):
        self.code = code
        super().__init__(message)

    def as_dict(self):
        return {"code": self.code, "message": str(self)}


def diagnostic(code, message, severity="WARNING", file=None):
    return dict(code=code, severity=severity, message=message, file=file,
                suggested_action="Review the identified source or project change.")
