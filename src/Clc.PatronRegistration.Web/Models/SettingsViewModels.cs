using Clc.PatronRegistration.Administration;
using Clc.PatronRegistration.Configuration;
using Clc.PatronRegistration.Web.Settings;
using System.Globalization;
using System.Text.RegularExpressions;

namespace Clc.PatronRegistration.Web.Models;

public enum ScopeOptionGroup { System, Libraries, Branches }
public sealed record ScopeOption(int OrganizationId, string DisplayName,
    ScopeOptionGroup Group = ScopeOptionGroup.Branches, string SortParent = "");
public sealed record FormCodeOption(string FormCode, string DisplayName, string? Description, int OwnerOrganizationId, bool IsRegistered = true);

public static class PreviewLinkMode
{
    public static bool AllowsLiveSubmission(bool? value) => value == true;
}

public static class SettingEditorDefaults
{
    public static string ValueFor(SettingDefinition definition, string? value) =>
        definition.ValueType == SettingValueType.Boolean && string.IsNullOrEmpty(value) ? "false" : value ?? string.Empty;
}

public static class SettingValuePresentation
{
    public const int CompactPreviewMaximumLength = 160;

    public static string FriendlyValue(SettingDefinition definition, string? value, bool hasValue = true)
    {
        if (!hasValue || value is null || value.Length == 0)
        {
            return Format(definition, value, hasValue);
        }

        if (definition.ValueType == SettingValueType.Enumeration)
        {
            return definition.Key.ToLowerInvariant() switch
            {
                "dl_format" when value.Equals("barcode", StringComparison.OrdinalIgnoreCase) => "Barcode",
                "dl_format" when value.Equals("magstripe", StringComparison.OrdinalIgnoreCase) => "Magnetic stripe",
                _ => value
            };
        }

        if (definition.Key.Equals("show_dl_ips", StringComparison.OrdinalIgnoreCase))
        {
            var prefixes = value.Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
            return prefixes.Length == 0 ? "Blank" : string.Join(", ", prefixes);
        }

        if ((definition.ValueType is SettingValueType.Date or SettingValueType.NullableDate) &&
            DateOnly.TryParseExact(value, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var date))
        {
            return date.ToString("MMMM d, yyyy", CultureInfo.InvariantCulture);
        }

        if (definition.Key.Equals("reset_seconds", StringComparison.OrdinalIgnoreCase))
        {
            return $"{value} seconds";
        }

        return Format(definition, value, hasValue);
    }

    public static string Format(SettingDefinition definition, string? value, bool hasValue)
    {
        if (!hasValue)
        {
            return "Not configured";
        }
        if (definition.IsSensitive)
        {
            return "Hidden";
        }
        if (definition.ValueType == SettingValueType.Image)
        {
            return string.IsNullOrWhiteSpace(value) ? "No image" : "Uploaded image";
        }
        if (value is null)
        {
            return "Not configured";
        }
        if (value.Length == 0)
        {
            return "Blank";
        }
        if (definition.ValueType == SettingValueType.Boolean && bool.TryParse(value, out var booleanValue))
        {
            if (definition.Group == SettingGroup.Require)
            {
                return booleanValue ? "Required" : "Optional";
            }
            return booleanValue ? "Yes" : "No";
        }
        return definition.ValueType is SettingValueType.LongString or SettingValueType.Html or SettingValueType.EmailTemplate ||
            SafeHtmlPolicy.IsHtmlExecutionContext(definition)
            ? CompactPreview(value)
            : value;
    }

    public static SettingRowPresentation ForRow(SettingRowViewModel row)
    {
        if (row.DraftOperation == DraftOperation.Upsert)
        {
            return new(SettingPresentationState.DraftChange, FriendlyValue(row.Definition, row.DraftValue, true),
                "Shared draft", FriendlyValue(row.Definition, row.Resolution.EffectiveValue, row.Resolution.SourceOrganizationId.HasValue));
        }
        if (row.DraftOperation == DraftOperation.RemoveOverride)
        {
            return new(SettingPresentationState.DraftChange,
                FriendlyValue(row.Definition, row.InheritedValue, row.HasInheritedValue),
                "Shared draft — use inherited value",
                FriendlyValue(row.Definition, row.InheritedValue, row.HasInheritedValue));
        }
        if (row.Resolution.OwnsOverride)
        {
            var value = FriendlyValue(row.Definition, row.Resolution.EffectiveValue, true);
            return new(SettingPresentationState.Customized, value, "Customized here", value);
        }
        if (row.Resolution.SourceOrganizationId.HasValue)
        {
            var value = FriendlyValue(row.Definition, row.Resolution.EffectiveValue, true);
            var source = string.IsNullOrWhiteSpace(row.InheritedSourceDescription) ? row.SourceDescription : row.InheritedSourceDescription;
            if (string.IsNullOrWhiteSpace(source) || string.Equals(source, "No value is configured", StringComparison.Ordinal))
            {
                source = row.Resolution.SourceOrganizationType;
            }
            return new(SettingPresentationState.Inherited, value, $"Inherited from {source}", value);
        }
        return new(SettingPresentationState.NotSet, "Not configured", "Not configured", "Not configured");
    }

    public static string CompactPreview(string value)
    {
        var normalized = Regex.Replace(value, @"\s+", " ").Trim();
        if (normalized.Length == 0)
        {
            return "Blank";
        }
        return normalized.Length <= CompactPreviewMaximumLength
            ? normalized
            : $"{normalized[..CompactPreviewMaximumLength].TrimEnd()}…";
    }
}

public enum SettingPresentationState { DraftChange, Customized, Inherited, NotSet }
public sealed record SettingRowPresentation(SettingPresentationState State, string Value, string Status,
    string CurrentValue);

public sealed record SettingAssetPresentation(int AssetId, string FileName, string PreviewUrl);

public sealed class SettingsIndexViewModel
{
    public int OrganizationId { get; set; }
    public string OrganizationName { get; set; } = string.Empty;
    public int LibraryId { get; set; }
    public string FormCode { get; set; } = string.Empty;
    public string FormDisplayName { get; set; } = string.Empty;
    public long ScopeVersion { get; set; }
    public SettingDraft? ActiveDraft { get; set; }
    public bool HasRestrictedDraftChanges { get; set; }
    public bool CanManageRestrictedDraft { get; set; }
    public IReadOnlyList<PreviewLinkRecord> PreviewLinks { get; set; } = [];
    public IReadOnlyList<ScopeOption> PreviewBranches { get; set; } = [];
    public bool IsGlobal { get; set; }
    public List<ScopeOption> Scopes { get; set; } = [];
    public List<FormCodeOption> FormCodes { get; set; } = [];
    public List<SettingRowViewModel> Settings { get; set; } = [];
}

public sealed record SettingsHelpViewModel(int? OrganizationId, string FormCode);

public sealed record SettingRowViewModel(
    string Token,
    SettingDefinition Definition,
    ResolvedSetting Resolution,
    string? DraftValue,
    DraftOperation? DraftOperation,
    long? DraftId,
    string SourceDescription = "No value is configured",
    string? InheritedValue = null,
    bool HasInheritedValue = false,
    SettingAssetPresentation? EffectiveAsset = null,
    bool EffectiveAssetMissing = false,
    SettingAssetPresentation? StagedAsset = null,
    bool StagedAssetMissing = false,
    SettingAssetPresentation? InheritedAsset = null,
    bool InheritedAssetMissing = false,
    string? InheritedSourceDescription = null,
    long? DraftRevision = null,
    string? ValidationError = null);

public static class SettingReviewPresentation
{
    public static string Live(SettingRowViewModel row)
    {
        if (row.Definition.IsSensitive)
        {
            return row.Resolution.SourceOrganizationId.HasValue ? "configured" : "not configured";
        }
        if (row.Definition.ValueType == SettingValueType.Image)
        {
            return LiveImage(row);
        }
        if (!row.Resolution.SourceOrganizationId.HasValue)
        {
            return "not configured";
        }
        var value = SettingValuePresentation.FriendlyValue(row.Definition, row.Resolution.EffectiveValue, true);
        return row.Resolution.OwnsOverride ? value : $"{value} · inherited from {row.SourceDescription}";
    }

    public static string Proposed(SettingRowViewModel row)
    {
        if (row.DraftOperation == DraftOperation.RemoveOverride)
        {
            if (!row.HasInheritedValue)
            {
                return row.Definition.ValueType == SettingValueType.Image
                    ? "no configured image"
                    : "remove customization; no inherited value configured";
            }
            var source = row.InheritedSourceDescription ?? "the inherited scope";
            if (row.Definition.ValueType == SettingValueType.Image)
            {
                return row.InheritedAssetMissing
                    ? $"use inherited image from {source} (image currently missing)"
                    : $"use inherited image from {source}";
            }
            return row.Definition.IsSensitive
                ? $"use inherited value from {source}"
                : $"use {SettingValuePresentation.FriendlyValue(row.Definition, row.InheritedValue, true)} from {source}";
        }
        if (row.Definition.IsSensitive)
        {
            return "replacement value entered";
        }
        if (row.Definition.ValueType == SettingValueType.Image)
        {
            return row.StagedAsset is not null && !string.IsNullOrWhiteSpace(row.StagedAsset.FileName)
                ? row.StagedAsset.FileName
                : row.StagedAssetMissing ? "missing staged image" : "uploaded image";
        }
        return SettingValuePresentation.FriendlyValue(row.Definition, row.DraftValue, true);
    }

    private static string LiveImage(SettingRowViewModel row)
    {
        if (row.EffectiveAsset is not null && !string.IsNullOrWhiteSpace(row.EffectiveAsset.FileName))
        {
            return row.EffectiveAsset.FileName;
        }
        if (row.EffectiveAssetMissing)
        {
            return "missing configured image";
        }
        if (!row.Resolution.SourceOrganizationId.HasValue)
        {
            return "no configured image";
        }
        return row.Resolution.OwnsOverride
            ? "configured image"
            : $"inherited image from {row.SourceDescription}";
    }
}

public sealed class SaveSettingsRequest
{
    private string formCode = string.Empty;
    public int OrganizationId { get; set; }
    public string FormCode { get => formCode; set => formCode = FormCodeNormalizer.Normalize(value); }
    public long ExpectedVersion { get; set; }
    public List<SettingMutationInput> Changes { get; set; } = [];
}

public sealed class SettingMutationInput
{
    public string Key { get; set; } = string.Empty;
    public string Operation { get; set; } = "Upsert";
    public string? Value { get; set; }
}

public sealed class SaveToSharedDraftRequest
{
    private string formCode = string.Empty;
    public int OrganizationId { get; set; }
    public string FormCode { get => formCode; set => formCode = FormCodeNormalizer.Normalize(value); }
    public long ExpectedVersion { get; set; }
    public long? ExpectedDraftId { get; set; }
    public long? ExpectedDraftRevision { get; set; }
    public List<SettingMutationInput> Changes { get; set; } = [];
}

public sealed record PreviewLinkCreatedViewModel(
    string PreviewUrl, long DraftId, int OrganizationId, string OrganizationDisplayName,
    string FormCode, string FormDisplayName, int OperationalBranchId,
    string OperationalBranchDisplayName, bool AllowLiveSubmission);

public sealed class PreviewLinkRequest
{
    private string formCode = string.Empty;
    public int OrganizationId { get; set; }
    public string FormCode { get => formCode; set => formCode = FormCodeNormalizer.Normalize(value); }
    public bool AllowLiveSubmission { get; set; }
    public int? OperationalBranchId { get; set; }
    public long? ExpectedDraftRevision { get; set; }
}

public sealed class FormsViewModel
{
    public int LibraryId { get; set; }
    public string LibraryName { get; set; } = string.Empty;
    public int SystemOrganizationId { get; set; }
    public bool IsGlobal { get; set; }
    public IReadOnlyList<FormCodeMetadata> Forms { get; set; } = [];
    public IReadOnlyList<FormCodeOption> LegacyForms { get; set; } = [];
    public IReadOnlyDictionary<int, string> OrganizationNames { get; set; } = new Dictionary<int, string>();
}

public sealed class FormCodeRequest
{
    private string formCode = string.Empty;
    public int OrganizationId { get; set; }
    public string FormCode { get => formCode; set => formCode = FormCodeNormalizer.Normalize(value); }
    public string DisplayName { get; set; } = string.Empty;
    public string? Description { get; set; }
    public DateTime? ExpectedModifiedAtUtc { get; set; }
}

public sealed class DeleteFormCodeViewModel
{
    public int OrganizationId { get; set; }
    public string OwnerOrganizationName { get; set; } = string.Empty;
    public string FormCode { get; set; } = string.Empty;
    public FormCodeDeletionKind Kind { get; set; }
    public string KindDisplayName => Kind switch
    {
        FormCodeDeletionKind.SystemDefinition => "System definition",
        FormCodeDeletionKind.LibraryDefinition => "Library definition",
        FormCodeDeletionKind.LibraryCustomization => "Library customization",
        _ => Kind.ToString()
    };
    public bool IsLegacy { get; set; }
    public string SnapshotFingerprint { get; set; } = string.Empty;
    public IReadOnlyList<string> AffectedOrganizationNames { get; set; } = [];
    public FormCodeImpact Impact { get; set; } = new(0, 0, 0, 0);
}
