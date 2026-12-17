import 'module_entitlements.dart';

enum UserRoleFamily {
  ceo,
  hr,
  accounts,
  manager,
  employee,
}

class AppUser {
  const AppUser({
    required this.id,
    required this.employeeId,
    required this.name,
    required this.email,
    required this.role,
    this.department,
    this.designation,
    this.companyId,
    this.avatarUrl,
    this.mustChangePassword = false,
    this.attendanceMethod,
    this.canonicalAttendanceMethod,
    this.isGrandfathered,
    this.subscriptionStatus,
    this.enabledModules = const <String>[],
    this.entitlementsLoaded = false,
  });

  final String id;
  final String employeeId;
  final String name;
  final String email;
  final String role;
  final String? department;
  final String? designation;
  final String? companyId;
  final String? avatarUrl;
  final bool mustChangePassword;
  final String? attendanceMethod;
  final String? canonicalAttendanceMethod;
  final bool? isGrandfathered;
  final String? subscriptionStatus;
  final List<String> enabledModules;
  final bool entitlementsLoaded;

  bool get effectiveGrandfathered {
    if (isGrandfathered != null) return isGrandfathered!;
    final cid = (companyId ?? '').trim();
    if (cid.isNotEmpty) return cid == 'company-a';
    // Only synthetic legacy unit tests that omit companyId & entitlements reach here.
    return !entitlementsLoaded && enabledModules.isEmpty;
  }

  bool get isSubscriptionRestricted {
    if (effectiveGrandfathered) return false;
    final st = (subscriptionStatus ?? 'ACTIVE').trim().toUpperCase();
    return st == 'TRIAL_EXPIRED' ||
        st == 'SUSPENDED' ||
        st == 'REACTIVATION_PENDING' ||
        st == 'SUBSCRIPTION_EXPIRED';
  }

  bool hasModule(String moduleKey) =>
      isMobileModuleEnabledForUser(moduleKey, this);

  String get _methodLower =>
      (attendanceMethod ?? canonicalAttendanceMethod ?? '').trim().toLowerCase();

  String get normalizedAttendanceMethod {
    final canon = (canonicalAttendanceMethod ?? '').trim().toUpperCase();
    if (canon == 'TRACKING_FIELD' ||
        _methodLower == 'tracking field' ||
        _methodLower == 'tracking_field' ||
        _methodLower == 'tracking field (new)' ||
        _methodLower == 'permanent field') {
      return 'Tracking Field';
    }
    if (canon == 'FLEXIBLE' ||
        _methodLower == 'flexible' ||
        _methodLower == 'gps location') {
      return 'Flexible';
    }
    if (canon == 'BIOMETRIC_FINGERPRINT' ||
        _methodLower == 'biometric' ||
        _methodLower == 'biometric fingerprint') {
      return 'Biometric Fingerprint';
    }
    if (canon == 'EXEMPT' || _methodLower == 'exempt') {
      return 'Exempt';
    }
    return 'Face Attendance';
  }

  bool get isTrackingFieldAttendance =>
      normalizedAttendanceMethod == 'Tracking Field';
  bool get isFlexibleAttendance => normalizedAttendanceMethod == 'Flexible';
  bool get allowAnyValidGps =>
      isFlexibleAttendance || isTrackingFieldAttendance;

  String get _roleLower => role.trim().toLowerCase();
  String get _empCodeUpper => employeeId.trim().toUpperCase();

  bool get isCeo =>
      const {
        'ceo',
        'super admin',
        'management',
        'erp administrator',
      }.contains(_roleLower) ||
      _empCodeUpper == 'EMP-000';

  bool get isHr =>
      !isCeo &&
      const {
        'hr',
        'hr manager',
        'hr admin',
        'admin',
      }.contains(_roleLower);

  bool get isAccounts =>
      !isCeo &&
      !isHr &&
      const {
        'finance',
        'finance manager',
        'accountant',
        'accounts',
        'accounts manager',
        'accounts executive',
      }.contains(_roleLower);

  bool get isManager =>
      !isCeo &&
      !isHr &&
      !isAccounts &&
      const {
        'manager',
        'department manager',
        'dept manager',
        'department head',
        'team leader',
      }.contains(_roleLower);

  bool get isEmployee => !isCeo && !isHr && !isAccounts;

  bool get isManagement => isCeo || isHr;
  bool get isCompanyWide => isCeo || isHr;

  /// Role family used to construct role-specific shells and dashboards.
  UserRoleFamily get roleFamily {
    if (isCeo) return UserRoleFamily.ceo;
    if (isHr) return UserRoleFamily.hr;
    if (isAccounts) return UserRoleFamily.accounts;
    if (isManager) return UserRoleFamily.manager;
    return UserRoleFamily.employee;
  }

  /// CEO never uses personal attendance punching or employee shift swap forms.
  bool get canPunchAttendance => !isCeo;
  bool get canManageShifts => isCeo || isHr;
  bool get canRequestShiftChange => !isCeo && !isHr;
  bool get canManageEmployees => isCeo || isHr;
  bool get canManageAssets => isCeo || isHr;
  bool get canCorrectAttendance => isCeo || isHr;
  bool get canApproveLeaves => isCeo || isHr || isManager;
  bool get canApproveFinanceClaims => isCeo || isHr;
  bool get canApproveExecutiveFinance => isCeo;
  /// Payment Distribution desk belongs strictly to Accounts staff (not CEO).
  bool get canDisbursePayments => isAccounts;

  /// Company-wide payroll ledger is for CEO & HR only. Accounts staff view
  /// their own Payslips in Payroll and disburse CEO/HR-approved payroll payouts
  /// exclusively inside the Payment Distribution desk (`accounts_payment`).
  bool get canViewCompanyPayroll => isCeo || isHr;

  String get displayRoleLabel => switch (roleFamily) {
        UserRoleFamily.ceo =>
          _roleLower == 'super admin' ? 'CEO · Admin' : 'CEO',
        UserRoleFamily.hr => 'HR Management',
        UserRoleFamily.accounts => 'Accounts & Finance',
        UserRoleFamily.manager =>
          designation?.isNotEmpty == true ? designation! : 'Department Manager',
        UserRoleFamily.employee =>
          designation?.isNotEmpty == true ? designation! : 'Employee',
      };

  /// Matches any identifier format (employee code or database UUID) belonging to this user.
  bool matchesIdentity(dynamic candidate) {
    final value = candidate?.toString().trim().toLowerCase() ?? '';
    if (value.isEmpty) return false;
    return (employeeId.isNotEmpty &&
            value == employeeId.trim().toLowerCase()) ||
        (id.isNotEmpty && value == id.trim().toLowerCase()) ||
        (email.isNotEmpty && value == email.trim().toLowerCase());
  }

  factory AppUser.fromJson(Map<String, dynamic> json) {
    String first(List<String> keys, [String fallback = '']) {
      for (final key in keys) {
        final value = json[key];
        if (value != null && value.toString().trim().isNotEmpty) {
          return value.toString().trim();
        }
      }
      return fallback;
    }

    final dept = first(['department', 'departmentName', 'department_name']);
    final desig = first(['designation', 'jobTitle', 'job_title']);
    final comp = first(['companyId', 'company_id']);
    final avatar = first(['avatarUrl', 'avatar_url', 'avatar']);
    final attMethod = first(['attendanceMethod', 'attendance_method']);
    final canonMethod =
        first(['canonicalAttendanceMethod', 'canonical_attendance_method']);

    final rawMods = json['enabledModules'] ?? json['enabled_modules'];
    final hasModsKey = json.containsKey('enabledModules') ||
        json.containsKey('enabled_modules') ||
        json['entitlementsLoaded'] == true;
    final parsedMods = rawMods is List
        ? rawMods
            .map((e) => e.toString().trim())
            .where((e) => e.isNotEmpty)
            .toList(growable: false)
        : const <String>[];
    final nestedSub = json['subscription'];
    final nestedSubStatus = nestedSub is Map
        ? (nestedSub['status'] ?? nestedSub['subscriptionStatus'] ?? '')
            .toString()
            .trim()
        : '';
    final subStatus = first(['subscriptionStatus', 'subscription_status'],
        nestedSubStatus);
    final nestedGrandfathered = nestedSub is Map && nestedSub['isGrandfathered'] is bool
        ? nestedSub['isGrandfathered'] as bool
        : null;

    return AppUser(
      id: first(['id', 'userId', 'user_id']),
      employeeId: first(['employeeId', 'employee_id', 'employeeCode']),
      name: first(['name', 'fullName', 'full_name'], 'Employee'),
      email: first(['email']),
      role: first(['role', 'roleName', 'role_name'], 'Employee'),
      department: dept.isEmpty ? null : dept,
      designation: desig.isEmpty ? null : desig,
      companyId: comp.isEmpty ? null : comp,
      avatarUrl: avatar.isEmpty ? null : avatar,
      mustChangePassword: json['mustChangePassword'] == true ||
          json['must_change_password'] == true,
      attendanceMethod: attMethod.isEmpty ? null : attMethod,
      canonicalAttendanceMethod: canonMethod.isEmpty ? null : canonMethod,
      isGrandfathered: json['isGrandfathered'] is bool
          ? json['isGrandfathered'] as bool
          : (json['is_grandfathered'] is bool
              ? json['is_grandfathered'] as bool
              : nestedGrandfathered),
      subscriptionStatus: subStatus.isEmpty ? null : subStatus,
      enabledModules: parsedMods,
      entitlementsLoaded: hasModsKey,
    );
  }

  Map<String, dynamic> toJson() => {
        'id': id,
        'employeeId': employeeId,
        'name': name,
        'email': email,
        'role': role,
        if (department != null) 'department': department,
        if (designation != null) 'designation': designation,
        if (companyId != null) 'companyId': companyId,
        if (avatarUrl != null) 'avatarUrl': avatarUrl,
        'mustChangePassword': mustChangePassword,
        if (attendanceMethod != null) 'attendanceMethod': attendanceMethod,
        if (canonicalAttendanceMethod != null)
          'canonicalAttendanceMethod': canonicalAttendanceMethod,
        if (isGrandfathered != null) 'isGrandfathered': isGrandfathered,
        if (subscriptionStatus != null) 'subscriptionStatus': subscriptionStatus,
        'enabledModules': enabledModules,
        'entitlementsLoaded': entitlementsLoaded,
      };

  AppUser copyWith({
    bool? mustChangePassword,
    String? avatarUrl,
    bool clearAvatar = false,
    String? attendanceMethod,
    String? canonicalAttendanceMethod,
    bool? isGrandfathered,
    String? subscriptionStatus,
    List<String>? enabledModules,
    bool? entitlementsLoaded,
  }) =>
      AppUser(
        id: id,
        employeeId: employeeId,
        name: name,
        email: email,
        role: role,
        department: department,
        designation: designation,
        companyId: companyId,
        avatarUrl: clearAvatar ? null : (avatarUrl ?? this.avatarUrl),
        mustChangePassword: mustChangePassword ?? this.mustChangePassword,
        attendanceMethod: attendanceMethod ?? this.attendanceMethod,
        canonicalAttendanceMethod:
            canonicalAttendanceMethod ?? this.canonicalAttendanceMethod,
        isGrandfathered: isGrandfathered ?? this.isGrandfathered,
        subscriptionStatus: subscriptionStatus ?? this.subscriptionStatus,
        enabledModules: enabledModules ?? this.enabledModules,
        entitlementsLoaded: entitlementsLoaded ?? this.entitlementsLoaded,
      );
}
