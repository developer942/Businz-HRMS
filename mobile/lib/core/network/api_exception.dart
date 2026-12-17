class ApiException implements Exception {
  const ApiException(this.message, {this.statusCode, this.code});

  final String message;
  final int? statusCode;
  final String? code;

  bool get isUnauthorized => statusCode == 401;
  bool get isForbidden => statusCode == 403;
  bool get isModuleNotEnabled =>
      statusCode == 403 && code == 'MODULE_NOT_ENABLED';
  bool get isTransientFailure =>
      statusCode == null ||
      (statusCode != null && statusCode! >= 500) ||
      code == 'REFRESH_TRANSIENT_FAILURE';
  bool get isNetworkFailure => statusCode == null;

  @override
  String toString() => message;
}
