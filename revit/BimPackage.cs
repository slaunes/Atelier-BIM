using System.Text.Json;

namespace AtelierBim.Revit;

internal sealed class BimPackage
{
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        MaxDepth = 32
    };

    public int Version { get; init; }
    public string? Name { get; init; }
    public PackagePart[]? Parts { get; init; }
    public Dictionary<string, JsonElement>? Metadata { get; init; }

    public static BimPackage Read(string path)
    {
        using var stream = File.OpenRead(path);
        BimPackage? package;
        try
        {
            package = JsonSerializer.Deserialize<BimPackage>(stream, JsonOptions);
        }
        catch (JsonException error)
        {
            throw new InvalidDataException("Le fichier BIM contient des données JSON illisibles.", error);
        }

        if (package?.Version != 1)
            throw new InvalidDataException("Ce fichier ne correspond pas à un paquet Atelier BIM version 1.");
        if (package.Parts is not { Length: > 0 })
            throw new InvalidDataException("Ce fichier ne contient aucune pièce 3D.");

        for (var index = 0; index < package.Parts.Length; index++)
        {
            var part = package.Parts[index];
            var label = Label(part?.Name, $"Pièce {index + 1}");
            if (part?.Positions is not { Length: >= 9 } positions || positions.Length % 3 != 0 ||
                part.Indices is not { Length: >= 3 } indices || indices.Length % 3 != 0)
            {
                throw new InvalidDataException($"« {label} » doit contenir des sommets XYZ et des indices de triangles.");
            }

            if (Array.Exists(positions, coordinate => !double.IsFinite(coordinate)) ||
                Array.Exists(indices, vertex => vertex < 0 || vertex >= positions.Length / 3))
            {
                throw new InvalidDataException($"« {label} » contient des coordonnées ou des indices hors limites.");
            }

            if (part.Color is not null && (part.Color.Length != 3 ||
                Array.Exists(part.Color, color => !double.IsFinite(color) || color < 0 || color > 1)))
            {
                throw new InvalidDataException($"« {label} » contient une couleur RVB hors limites.");
            }
        }

        return package;
    }

    public static string Label(string? value, string fallback) =>
        string.IsNullOrWhiteSpace(value) ? fallback : value.Trim();
}

internal sealed class PackagePart
{
    public string? Name { get; init; }
    public string? IfcClass { get; init; }
    public double[] Positions { get; init; } = [];
    public int[] Indices { get; init; } = [];
    public double[]? Color { get; init; }
    public Dictionary<string, JsonElement>? Properties { get; init; }
}
