#include <SketchUpAPI/sketchup.h>
#include <SketchUpAPI/geometry.h>
#include <SketchUpAPI/color.h>
#include <SketchUpAPI/model/model.h>
#include <SketchUpAPI/model/entities.h>
#include <SketchUpAPI/model/group.h>
#include <SketchUpAPI/model/drawing_element.h>
#include <SketchUpAPI/model/geometry_input.h>
#include <SketchUpAPI/model/material.h>

#include <array>
#include <bit>
#include <cmath>
#include <cstdint>
#include <fstream>
#include <iostream>
#include <stdexcept>
#include <string>

namespace {

static_assert(std::endian::native == std::endian::little);
constexpr std::uint32_t maxTriangles = 2'000'000;

void check(SUResult result, const char* action) {
    if (result != SU_ERROR_NONE) {
        throw std::runtime_error(std::string(action) + " (code SketchUp " + std::to_string(result) + ").");
    }
}

template<class T>
T read(std::istream& input) {
    T value{};
    if (!input.read(reinterpret_cast<char*>(&value), sizeof(value))) {
        throw std::runtime_error("Fichier géométrique incomplet.");
    }
    return value;
}

std::string readName(std::istream& input) {
    const auto length = read<std::uint32_t>(input);
    if (length > 4096) throw std::runtime_error("Nom de groupe SketchUp trop long.");
    std::string name(length, '\0');
    if (!input.read(name.data(), length) || name.find('\0') != std::string::npos) {
        throw std::runtime_error("Nom de groupe SketchUp illisible.");
    }
    return name;
}

struct Session {
    Session() { SUInitialize(); }
    ~Session() { SUTerminate(); }
};

struct Geometry {
    SUGeometryInputRef ref = SU_INVALID;
    Geometry() { check(SUGeometryInputCreate(&ref), "Création de la géométrie"); }
    ~Geometry() { if (SUIsValid(ref)) SUGeometryInputRelease(&ref); }
};

struct Loop {
    SULoopInputRef ref = SU_INVALID;
    Loop() { check(SULoopInputCreate(&ref), "Création d’un triangle"); }
    ~Loop() { if (SUIsValid(ref)) SULoopInputRelease(&ref); }
};

struct Model {
    SUModelRef ref = SU_INVALID;
    Model() { check(SUModelCreate(&ref), "Création du modèle"); }
    ~Model() { if (SUIsValid(ref)) SUModelRelease(&ref); }
};

void writePart(std::istream& input, SUModelRef model, SUEntitiesRef entities, std::uint32_t part,
               std::uint32_t& vertexTotal, std::uint32_t& triangleTotal) {
    const auto name = readName(input);
    const auto vertexCount = read<std::uint32_t>(input);
    const auto triangleCount = read<std::uint32_t>(input);
    const auto rgb = read<std::uint32_t>(input);
    if (vertexCount > maxTriangles * 3 - vertexTotal || triangleCount > maxTriangles - triangleTotal) {
        throw std::runtime_error("Le modèle dépasse la limite de géométrie SketchUp.");
    }
    vertexTotal += vertexCount;
    triangleTotal += triangleCount;

    Geometry geometry;
    for (std::uint32_t i = 0; i < vertexCount; ++i) {
        const auto position = read<SUPoint3D>(input);
        if (!std::isfinite(position.x) || !std::isfinite(position.y) || !std::isfinite(position.z)) {
            throw std::runtime_error("Le modèle contient des coordonnées non valides.");
        }
        check(SUGeometryInputAddVertex(geometry.ref, &position), "Ajout d’un sommet");
    }

    for (std::uint32_t i = 0; i < triangleCount; ++i) {
        const auto vertices = read<std::array<std::uint32_t, 3>>(input);
        if (vertices[0] >= vertexCount || vertices[1] >= vertexCount || vertices[2] >= vertexCount) {
            throw std::runtime_error("Indice de sommet hors limites.");
        }
        if (vertices[0] == vertices[1] || vertices[1] == vertices[2] || vertices[2] == vertices[0]) continue;
        Loop loop;
        for (const auto index : vertices) check(SULoopInputAddVertexIndex(loop.ref, index), "Indice du triangle");
        check(SUGeometryInputAddFace(geometry.ref, &loop.ref, nullptr), "Ajout du triangle");
    }

    SUGroupRef group = SU_INVALID;
    check(SUGroupCreate(&group), "Création du groupe");
    check(SUEntitiesAddGroup(entities, group), "Ajout du groupe");
    check(SUGroupSetName(group, name.c_str()), "Nom du groupe");
    SUEntitiesRef groupEntities = SU_INVALID;
    check(SUGroupGetEntities(group, &groupEntities), "Entités du groupe");
    check(SUEntitiesFill(groupEntities, geometry.ref, true), "Écriture du maillage SketchUp");

    SUMaterialRef material = SU_INVALID;
    check(SUMaterialCreate(&material), "Création du matériau");
    const auto materialName = "Atelier BIM " + std::to_string(part + 1);
    check(SUMaterialSetName(material, materialName.c_str()), "Nom du matériau");
    const SUColor rgba{static_cast<std::uint8_t>(rgb >> 16), static_cast<std::uint8_t>(rgb >> 8),
        static_cast<std::uint8_t>(rgb), 255};
    check(SUMaterialSetColor(material, &rgba), "Couleur du matériau");
    check(SUModelAddMaterials(model, 1, &material), "Enregistrement du matériau");
    check(SUDrawingElementSetMaterial(SUGroupToDrawingElement(group), material), "Matériau du groupe");
}

} // namespace

int main(int argc, char* argv[]) {
    if (argc != 3) return 2;
    try {
        std::ifstream input(argv[1], std::ios::binary);
        constexpr std::array<char, 8> signature{'A', 'B', 'S', 'K', 'P', '1', '\r', '\n'};
        if (read<std::array<char, 8>>(input) != signature) throw std::runtime_error("Format de géométrie SketchUp invalide.");
        const auto name = readName(input);
        const auto count = read<std::uint32_t>(input);
        if (count == 0 || count > 50'000) throw std::runtime_error("Nombre de groupes SketchUp non valide.");

        Session session;
        Model model;
        check(SUModelSetName(model.ref, name.c_str()), "Nom du modèle");
        SUEntitiesRef entities = SU_INVALID;
        check(SUModelGetEntities(model.ref, &entities), "Accès aux entités");
        std::uint32_t vertices = 0;
        std::uint32_t triangles = 0;
        for (std::uint32_t part = 0; part < count; ++part) {
            writePart(input, model.ref, entities, part, vertices, triangles);
        }
        if (!triangles) throw std::runtime_error("Aucun triangle à exporter.");
        if (input.peek() != std::char_traits<char>::eof()) throw std::runtime_error("Données supplémentaires inattendues.");
        check(SUModelSaveToFileWithVersion(model.ref, argv[2], SUModelVersion_SU2021), "Écriture du fichier SketchUp");
        return 0;
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
