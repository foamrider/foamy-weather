#version 440
// Vertex stage for the Foamy Weather sky themes (WeatherBackground.qml).
// Keep `buf` identical in sky.vert and sky.frag (tests/shader-block.test.js).
layout(location = 0) in vec4 qt_Vertex;
layout(location = 1) in vec2 qt_MultiTexCoord0;
layout(location = 0) out vec2 qt_TexCoord0;

layout(std140, binding = 0) uniform buf {
    mat4 qt_Matrix;
    float qt_Opacity;
    float u_time;
    vec2 u_res;
    vec2 u_splash;
    vec2 u_calm;
    float u_sunEl;
    float u_cover;
    float u_rain;
    float u_snow;
    float u_thunder;
    float u_wind;
    float u_haze;
    float u_aurora;
    vec4 u_surface;
    float u_windOff;
    float u_cornerRadius;
    float u_theme;
    float u_windDir;
};

void main() {
    qt_TexCoord0 = qt_MultiTexCoord0;
    gl_Position = qt_Matrix * qt_Vertex;
}
